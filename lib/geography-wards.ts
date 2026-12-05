import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase-admin";
import {
  GEOGRAPHY_CACHE_READ_TIMEOUT_MS,
  revalidatePublicGeography,
} from "@/lib/geography-cache";
import { GEOGRAPHY_DATACENTER_CITIES } from "@/lib/geography-snapshot";
import { fetchRealWards, type RealWard } from "@/lib/real-wards";
import { TEAM_EMAIL_HOGQL_REGEX } from "@/lib/team-accounts";

/**
 * Ward count and ward pins for the public map ("Creators & signups from X
 * wards · Y cities · Z people").
 *
 * Which wards count: exactly the wards founder metrics counts as "Total wards"
 * (lib/real-wards fetchRealWards, which runs lib/new-wards computeRealWards):
 * an organization with a published sheet whose owner is not a team or test
 * account, all time. The map and /admin/metrics cannot drift apart because
 * they share that rule.
 *
 * Where a ward goes: the best location we already have, nothing new collected.
 *   1. The organizer's own PostHog GeoIP city, all time, on any event from
 *      their signed in account (current owner, else the original creator;
 *      team and test accounts never place a ward).
 *   2. Otherwise the most common GeoIP city of the people on the ward's sheets
 *      (viewers and signups), all time, leaving out team members.
 * Datacenter cities are dropped in both. A ward with neither stays counted but
 * has no pin. Nothing in the database stores a city or coordinates for a ward.
 *
 * Stored by the geography wards cron in its own geography_snapshot_cache row
 * (id "ward_count", jsonb column) so no schema change is needed, and read with
 * the city row by the public map endpoint, so it shares that endpoint's CDN
 * caching. Only counts and city level points are stored or served.
 */
export const WARD_COUNT_ROW_ID = "ward_count";

/** Last ward summary this instance read, used when a later read is slow or fails. */
let lastGoodWardSummary: WardSummary | undefined;

/** Test only. */
export function clearLastGoodWardCount(): void {
  lastGoodWardSummary = undefined;
}

const POSTHOG_HOST =
  process.env.NEXT_PUBLIC_POSTHOG_HOST?.replace(/\/$/, "") ||
  "https://us.i.posthog.com";
const POSTHOG_PROJECT_ID = process.env.POSTHOG_PROJECT_ID || "370646";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Datacenter GeoIP cities, kept in step with GEOGRAPHY_HOGQL. */
const DATACENTER_CITIES_SQL =
  "'Boydton', 'Ashburn', 'Council Bluffs', 'Boardman', 'Des Moines', 'The Dalles', 'Reston', 'Herndon', 'Secaucus', 'Slough'";

/** A city with the number of wards placed in it. City level only. */
export interface WardCity {
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  wardCount: number;
}

export interface WardSummary {
  totalWards: number;
  /** Placed wards by city. Absent on a row written before wards had pins. */
  wardCities?: WardCity[];
}

export interface OrganizerCityRow {
  userId: string;
  city: string;
  country: string;
  n: number;
  lat: number;
  lng: number;
}

export interface SheetCityRow {
  sheetId: string;
  city: string;
  country: string;
  people: number;
  n: number;
  lat: number;
  lng: number;
}

function safeUuids(ids: Iterable<string>): string[] {
  return [...new Set([...ids].map((id) => id.toLowerCase()).filter((id) => UUID_RE.test(id)))];
}

/** All time GeoIP city of each signed in organizer, through their merged PostHog person. */
export function buildOrganizerCitiesQuery(userIds: Iterable<string>): string {
  const list = safeUuids(userIds).map((id) => `'${id}'`).join(", ") || "''";
  return `
SELECT
  p.distinct_id AS user_id,
  e.properties.$geoip_city_name AS city,
  e.properties.$geoip_country_code AS country,
  count() AS n,
  avg(toFloat(e.properties.$geoip_latitude)) AS lat,
  avg(toFloat(e.properties.$geoip_longitude)) AS lng
FROM events e
INNER JOIN (
  SELECT person_id, distinct_id FROM person_distinct_ids WHERE distinct_id IN (${list})
) p ON e.person_id = p.person_id
WHERE e.properties.$geoip_city_name IS NOT NULL
  AND e.properties.$geoip_city_name != ''
  AND e.properties.$geoip_latitude IS NOT NULL
  AND e.properties.$geoip_longitude IS NOT NULL
  AND e.properties.$geoip_city_name NOT IN (${DATACENTER_CITIES_SQL})
GROUP BY user_id, city, country
LIMIT 20000
`;
}

/** All time GeoIP city of the people on each ward sheet, team members left out. */
export function buildSheetCitiesQuery(sheetIds: Iterable<string>): string {
  const list = safeUuids(sheetIds).map((id) => `'${id}'`).join(", ") || "''";
  const sheet = "lower(coalesce(toString(properties.campaign_id), toString(properties.event_id), ''))";
  return `
SELECT
  ${sheet} AS sheet_id,
  properties.$geoip_city_name AS city,
  properties.$geoip_country_code AS country,
  uniq(person_id) AS people,
  count() AS n,
  avg(toFloat(properties.$geoip_latitude)) AS lat,
  avg(toFloat(properties.$geoip_longitude)) AS lng
FROM events
WHERE ${sheet} IN (${list})
  AND properties.$geoip_city_name IS NOT NULL
  AND properties.$geoip_city_name != ''
  AND properties.$geoip_latitude IS NOT NULL
  AND properties.$geoip_longitude IS NOT NULL
  AND properties.$geoip_city_name NOT IN (${DATACENTER_CITIES_SQL})
  AND not match(lower(coalesce(toString(person.properties.email), '')), '${TEAM_EMAIL_HOGQL_REGEX}')
GROUP BY sheet_id, city, country
LIMIT 50000
`;
}

type Tally = { weight: number; n: number; latSum: number; lngSum: number; city: string; country: string };

function usablePoint(city: string, lat: number, lng: number): boolean {
  return (
    city.trim() !== "" &&
    !GEOGRAPHY_DATACENTER_CITIES.has(city) &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat !== 0 &&
    lng !== 0
  );
}

function cityKey(city: string, country: string): string {
  return `${city.trim().toLowerCase()}|${country.trim().toUpperCase()}`;
}

function add(map: Map<string, Tally>, city: string, country: string, weight: number, n: number, lat: number, lng: number) {
  const key = cityKey(city, country);
  const t = map.get(key) ?? { weight: 0, n: 0, latSum: 0, lngSum: 0, city: city.trim(), country: country.trim() };
  t.weight += weight;
  t.n += n;
  t.latSum += lat * n;
  t.lngSum += lng * n;
  map.set(key, t);
}

/** Most common city first (weight, then event count, then name so ties are stable). */
function best(map: Map<string, Tally>): Tally | null {
  let top: [string, Tally] | null = null;
  for (const entry of map.entries()) {
    if (!top) top = entry;
    else {
      const [k, t] = entry;
      const [tk, tt] = top;
      if (t.weight > tt.weight || (t.weight === tt.weight && (t.n > tt.n || (t.n === tt.n && k < tk)))) top = entry;
    }
  }
  return top ? top[1] : null;
}

export interface WardPlacement {
  cities: WardCity[];
  plotted: number;
  byOrganizer: number;
  bySheet: number;
}

/** Pure: put each ward in its best known city, then group wards by city. */
export function placeWards(
  wards: RealWard[],
  organizerRows: OrganizerCityRow[],
  sheetRows: SheetCityRow[],
): WardPlacement {
  const byUser = new Map<string, OrganizerCityRow[]>();
  for (const r of organizerRows) {
    const id = r.userId.toLowerCase();
    byUser.set(id, [...(byUser.get(id) ?? []), r]);
  }
  const bySheetId = new Map<string, SheetCityRow[]>();
  for (const r of sheetRows) {
    const id = r.sheetId.toLowerCase();
    bySheetId.set(id, [...(bySheetId.get(id) ?? []), r]);
  }

  const grouped = new Map<string, { city: string; country: string; latSum: number; lngSum: number; wards: number }>();
  let byOrganizer = 0;
  let bySheet = 0;
  for (const ward of wards) {
    // Current owner first; the original creator only when the owner has no known city.
    let pick: Tally | null = null;
    for (const id of new Set(ward.ownerIds.map((v) => v.toLowerCase()))) {
      const own = new Map<string, Tally>();
      for (const r of byUser.get(id) ?? []) {
        if (r.n > 0 && usablePoint(r.city, r.lat, r.lng)) add(own, r.city, r.country, r.n, r.n, r.lat, r.lng);
      }
      pick = best(own);
      if (pick) break;
    }
    if (pick) {
      byOrganizer += 1;
    } else {
      const sheets = new Map<string, Tally>();
      for (const id of new Set(ward.sheetIds.map((v) => v.toLowerCase()))) {
        for (const r of bySheetId.get(id) ?? []) {
          if (r.people > 0 && r.n > 0 && usablePoint(r.city, r.lat, r.lng)) {
            add(sheets, r.city, r.country, r.people, r.n, r.lat, r.lng);
          }
        }
      }
      pick = best(sheets);
      if (pick) bySheet += 1;
    }
    if (!pick || pick.n <= 0) continue;
    const key = cityKey(pick.city, pick.country);
    const g = grouped.get(key) ?? { city: pick.city, country: pick.country, latSum: 0, lngSum: 0, wards: 0 };
    g.latSum += pick.latSum / pick.n;
    g.lngSum += pick.lngSum / pick.n;
    g.wards += 1;
    grouped.set(key, g);
  }

  const cities = [...grouped.values()]
    .map((g) => ({
      city: g.city,
      country: g.country,
      latitude: Math.round((g.latSum / g.wards) * 1e4) / 1e4,
      longitude: Math.round((g.lngSum / g.wards) * 1e4) / 1e4,
      wardCount: g.wards,
    }))
    .sort((a, b) => b.wardCount - a.wardCount || a.city.localeCompare(b.city));
  return { cities, plotted: byOrganizer + bySheet, byOrganizer, bySheet };
}

async function runHogQL(query: string): Promise<unknown[][] | null> {
  const apiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim();
  if (!apiKey) return null;
  const response = await fetch(`${POSTHOG_HOST}/api/projects/${POSTHOG_PROJECT_ID}/query/`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
    cache: "no-store",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("PostHog ward location query failed:", response.status, text.slice(0, 500));
    return null;
  }
  const data = await response.json();
  return (data.results || []) as unknown[][];
}

export interface WardCountResult {
  totalWards: number;
  /** Wards that got a pin (not shown on the page). */
  plottedWards: number;
  placedByOrganizer: number;
  placedBySheet: number;
}

/** Cron only. Counts wards in Supabase, places them with PostHog, upserts the ward row. */
export async function refreshWardCount(
  admin: SupabaseClient = createServiceRoleClient(),
): Promise<{ refreshed: true; result: WardCountResult } | { refreshed: false; reason: string }> {
  if (!process.env.POSTHOG_PERSONAL_API_KEY?.trim()) {
    return { refreshed: false, reason: "missing_posthog_personal_api_key" };
  }
  const wards = await fetchRealWards(admin);
  if (!wards) return { refreshed: false, reason: "auth_users_incomplete" };
  if (wards.length === 0) return { refreshed: false, reason: "no_wards" };

  const [organizerRaw, sheetRaw] = await Promise.all([
    runHogQL(buildOrganizerCitiesQuery(wards.flatMap((w) => w.ownerIds))),
    runHogQL(buildSheetCitiesQuery(wards.flatMap((w) => w.sheetIds))),
  ]);
  if (!organizerRaw || !sheetRaw) return { refreshed: false, reason: "posthog_query_failed" };

  const placement = placeWards(
    wards,
    organizerRaw.map((r) => ({
      userId: String(r[0] ?? ""),
      city: String(r[1] ?? ""),
      country: String(r[2] ?? ""),
      n: Number(r[3]) || 0,
      lat: Number(r[4]),
      lng: Number(r[5]),
    })),
    sheetRaw.map((r) => ({
      sheetId: String(r[0] ?? ""),
      city: String(r[1] ?? ""),
      country: String(r[2] ?? ""),
      people: Number(r[3]) || 0,
      n: Number(r[4]) || 0,
      lat: Number(r[5]),
      lng: Number(r[6]),
    })),
  );

  const result: WardCountResult = {
    totalWards: wards.length,
    plottedWards: placement.plotted,
    placedByOrganizer: placement.byOrganizer,
    placedBySheet: placement.bySheet,
  };
  const { error } = await admin.from("geography_snapshot_cache" as never).upsert(
    {
      id: WARD_COUNT_ROW_ID,
      cities: { ...result, wardCities: placement.cities },
      total_cities: 0,
      total_users: 0,
      refreshed_at: new Date().toISOString(),
      source: "posthog",
    } as never,
    { onConflict: "id" },
  );
  if (error) return { refreshed: false, reason: `write: ${error.message}` };
  revalidatePublicGeography();
  return { refreshed: true, result };
}

/**
 * Display path: the stored ward summary. Falls back to this instance's last
 * good one when the read is slow or fails, and is undefined before the first
 * refresh, so the line simply leaves wards out.
 */
export async function readWardSummary(): Promise<WardSummary | undefined> {
  if (
    !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    !(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim())
  ) {
    return undefined;
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const admin = createServiceRoleClient();
    const pending = admin
      .from("geography_snapshot_cache" as never)
      .select("cities")
      .eq("id", WARD_COUNT_ROW_ID)
      .abortSignal(controller.signal)
      .maybeSingle();
    void Promise.resolve(pending).then(
      () => {},
      () => {},
    );
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("ward count read timeout"));
      }, GEOGRAPHY_CACHE_READ_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([pending, timedOut]);
    if (error) return lastGoodWardSummary;
    const summary = parseWardSummaryRow(data);
    if (summary) lastGoodWardSummary = summary;
    return summary ?? lastGoodWardSummary;
  } catch {
    return lastGoodWardSummary;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseWardCities(value: unknown): WardCity[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: WardCity[] = [];
  for (const c of value as Partial<WardCity>[]) {
    if (
      c &&
      typeof c.city === "string" &&
      c.city &&
      typeof c.country === "string" &&
      Number.isFinite(c.latitude) &&
      Number.isFinite(c.longitude) &&
      c.latitude !== 0 &&
      c.longitude !== 0 &&
      Number.isInteger(c.wardCount) &&
      (c.wardCount as number) > 0
    ) {
      // Copy only the public fields; anything else in the row stays server side.
      out.push({
        city: c.city,
        country: c.country,
        latitude: c.latitude as number,
        longitude: c.longitude as number,
        wardCount: c.wardCount as number,
      });
    }
  }
  return out;
}

export function parseWardSummaryRow(row: unknown): WardSummary | undefined {
  const stored = (row as { cities?: unknown } | null)?.cities;
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return undefined;
  const n = (stored as { totalWards?: unknown }).totalWards;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) return undefined;
  const wardCities = parseWardCities((stored as { wardCities?: unknown }).wardCities);
  return wardCities ? { totalWards: n, wardCities } : { totalWards: n };
}

/** Test and tooling helper: the ward count alone. */
export function parseWardCountRow(row: unknown): number | undefined {
  return parseWardSummaryRow(row)?.totalWards;
}

export interface MapPin {
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  userCount: number;
  wardCount?: number;
}

/**
 * Pure: add each ward city to the people pins. A city that already has a
 * people pin keeps that pin's point and gains its ward count; a city with only
 * wards gets its own pin with no people.
 */
export function mergeWardPins<T extends { city: string; country: string; latitude: number; longitude: number; userCount: number }>(
  cities: T[],
  wardCities: WardCity[] | undefined,
): Array<T | MapPin> {
  if (!wardCities || wardCities.length === 0) return cities;
  const out: Array<T | MapPin> = cities.map((c) => ({ ...c }));
  const index = new Map<string, number>();
  out.forEach((c, i) => index.set(cityKey(c.city, c.country), i));
  for (const w of wardCities) {
    const i = index.get(cityKey(w.city, w.country));
    if (i === undefined) {
      index.set(cityKey(w.city, w.country), out.length);
      out.push({
        city: w.city,
        country: w.country,
        latitude: w.latitude,
        longitude: w.longitude,
        userCount: 0,
        wardCount: w.wardCount,
      });
    } else {
      (out[i] as MapPin).wardCount = w.wardCount;
    }
  }
  return out;
}

type PlainPin = { city: string; country: string; latitude: number; longitude: number; userCount: number };

/** Map payload plus the ward count and ward pins. Same output for every surface. */
export function withWardSummary<P extends { cities: PlainPin[] }>(
  payload: P,
  summary: WardSummary | undefined,
): Omit<P, "cities"> & { cities: Array<PlainPin | MapPin>; totalWards?: number } {
  if (!summary) return payload;
  return {
    ...payload,
    cities: mergeWardPins(payload.cities, summary.wardCities),
    totalWards: summary.totalWards,
  };
}
