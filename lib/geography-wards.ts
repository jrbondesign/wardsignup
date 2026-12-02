import { createServiceRoleClient } from "@/lib/supabase-admin";
import { normalizeWardName } from "@/lib/ward-name";
import { getTestCampaignIds, GEOGRAPHY_CACHE_READ_TIMEOUT_MS } from "@/lib/geography-cache";

/** Last ward count this instance read, used when a later read is slow or fails. */
let lastGoodWardCount: number | undefined;

/** Test only. */
export function clearLastGoodWardCount(): void {
  lastGoodWardCount = undefined;
}

/**
 * Ward count for the line above the public map ("Creators & signups from
 * X wards · Y cities · Z people").
 *
 * Same source, window and exclusions as the city and people counts: the map
 * events in PostHog over the last 90 days (event_created and the signup
 * events), with a GeoIP city that is not a datacenter city, minus sheets that
 * belong to test wards (getTestCampaignIds). Each sheet is then mapped to its
 * ward through Supabase.
 *
 * Ward key: an organization's Ward/Unit (organizations.ward_name, trimmed,
 * case and punctuation folded) when it is set, so a ward's Relief Society and
 * Elders Quorum count once. Organizations without a Ward/Unit count as their
 * own ward (the same unit founder metrics uses for "Total wards"). A sheet
 * with no organization counts by its creator.
 *
 * Stored by the geography wards cron in its own geography_snapshot_cache row
 * (id "ward_count", count in the jsonb column) so no schema change is needed,
 * and read with the city row by the public map endpoint, so it shares that
 * endpoint's CDN caching.
 */
export const WARD_COUNT_ROW_ID = "ward_count";

const POSTHOG_HOST =
  process.env.NEXT_PUBLIC_POSTHOG_HOST?.replace(/\/$/, "") ||
  "https://us.i.posthog.com";
const POSTHOG_PROJECT_ID = process.env.POSTHOG_PROJECT_ID || "370646";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Datacenter GeoIP cities, kept in step with GEOGRAPHY_HOGQL. */
const DATACENTER_CITIES_SQL =
  "'Boydton', 'Ashburn', 'Council Bluffs', 'Boardman', 'Des Moines', 'The Dalles', 'Reston', 'Herndon', 'Secaucus', 'Slough'";

/** Distinct sheets behind the map events (same filters as GEOGRAPHY_HOGQL). */
export function buildWardSheetsQuery(excludeCampaignIds: string[]): string {
  const ids = excludeCampaignIds.filter((id) => UUID_RE.test(id));
  const exclude = ids.length
    ? `\n    AND coalesce(toString(properties.campaign_id), toString(properties.event_id), '') NOT IN (${ids
        .map((id) => `'${id}'`)
        .join(", ")})`
    : "";
  return `
SELECT DISTINCT coalesce(toString(properties.campaign_id), toString(properties.event_id), '') AS sheet_id
FROM events
WHERE timestamp >= now() - INTERVAL 90 DAY
    AND event IN (
      'event_created',
      'signup_completed',
      'item_signup_completed',
      'signup_created',
      'item_signup_created'
    )${exclude}
    AND properties.$geoip_city_name IS NOT NULL
    AND properties.$geoip_city_name != ''
    AND properties.$geoip_latitude IS NOT NULL
    AND properties.$geoip_longitude IS NOT NULL
    AND properties.$geoip_city_name NOT IN (${DATACENTER_CITIES_SQL})
LIMIT 10000
`;
}

/** Fold a Ward/Unit name for matching: "Mesa 5th Ward." and "mesa  5th ward" are one ward. */
export function wardNameKey(input: unknown): string | null {
  const name = normalizeWardName(input);
  if (!name) return null;
  const folded = name
    .toLowerCase()
    .replace(/[.,;:'"()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return folded || null;
}

export interface WardSheet {
  id: string;
  organization_id: string | null;
  created_by: string | null;
  user_email: string | null;
}

export interface WardCountResult {
  totalWards: number;
  /** Sheets that resolved to a ward. */
  sheets: number;
  /** Distinct organizations behind those sheets. */
  organizations: number;
  /** Organizations folded into another one through a shared Ward/Unit. */
  mergedByWardName: number;
}

/** Pure: distinct wards for a set of sheets. */
export function countWards(opts: {
  sheetIds: string[];
  sheets: WardSheet[];
  wardNameByOrgId: Map<string, string | null>;
}): WardCountResult {
  const sheetById = new Map(opts.sheets.map((s) => [s.id, s]));
  const wardKeys = new Set<string>();
  const orgIds = new Set<string>();
  const orgsByKey = new Map<string, Set<string>>();
  let sheets = 0;
  for (const id of new Set(opts.sheetIds)) {
    const sheet = sheetById.get(id);
    if (!sheet) continue; // deleted sheet or not a sheet id
    sheets += 1;
    let key: string;
    if (sheet.organization_id) {
      orgIds.add(sheet.organization_id);
      const ward = wardNameKey(opts.wardNameByOrgId.get(sheet.organization_id));
      key = ward ? `ward:${ward}` : `org:${sheet.organization_id}`;
      const set = orgsByKey.get(key) ?? new Set<string>();
      set.add(sheet.organization_id);
      orgsByKey.set(key, set);
    } else {
      const owner = sheet.created_by ?? sheet.user_email?.trim().toLowerCase() ?? sheet.id;
      key = `owner:${owner}`;
    }
    wardKeys.add(key);
  }
  let mergedByWardName = 0;
  for (const set of orgsByKey.values()) mergedByWardName += Math.max(0, set.size - 1);
  return { totalWards: wardKeys.size, sheets, organizations: orgIds.size, mergedByWardName };
}

async function fetchSheetIdsFromPostHog(): Promise<string[] | null> {
  const apiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim();
  if (!apiKey) return null;
  const query = buildWardSheetsQuery(await getTestCampaignIds());
  const response = await fetch(`${POSTHOG_HOST}/api/projects/${POSTHOG_PROJECT_ID}/query/`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
    cache: "no-store",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("PostHog ward sheets query failed:", response.status, text.slice(0, 500));
    return null;
  }
  const data = await response.json();
  return ((data.results || []) as unknown[][])
    .map((row) => String(row[0] ?? ""))
    .filter((id) => UUID_RE.test(id));
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Cron only. Pulls PostHog, resolves wards in Supabase, upserts the ward row. */
export async function refreshWardCount(): Promise<
  { refreshed: true; result: WardCountResult } | { refreshed: false; reason: string }
> {
  const sheetIds = await fetchSheetIdsFromPostHog();
  if (!sheetIds) {
    return {
      refreshed: false,
      reason: process.env.POSTHOG_PERSONAL_API_KEY?.trim()
        ? "posthog_query_failed"
        : "missing_posthog_personal_api_key",
    };
  }
  if (sheetIds.length === 0) return { refreshed: false, reason: "empty_result" };

  const admin = createServiceRoleClient();
  const sheets: WardSheet[] = [];
  for (const ids of chunk(sheetIds, 100)) {
    const { data, error } = await admin
      .from("campaigns" as never)
      .select("id, organization_id, created_by, user_email")
      .in("id", ids);
    if (error) return { refreshed: false, reason: `campaigns: ${error.message}` };
    sheets.push(...((data ?? []) as WardSheet[]));
  }

  const orgIds = [...new Set(sheets.map((s) => s.organization_id).filter((v): v is string => Boolean(v)))];
  const wardNameByOrgId = new Map<string, string | null>();
  for (const ids of chunk(orgIds, 100)) {
    const { data, error } = await admin
      .from("organizations" as never)
      .select("id, ward_name")
      .in("id", ids);
    // Without the Ward/Unit column every organization still counts on its own.
    if (error) {
      console.warn("ward count: organizations.ward_name unavailable:", error.message);
      break;
    }
    for (const row of (data ?? []) as { id: string; ward_name: string | null }[]) {
      wardNameByOrgId.set(row.id, row.ward_name);
    }
  }

  const result = countWards({ sheetIds, sheets, wardNameByOrgId });
  if (result.totalWards === 0) return { refreshed: false, reason: "no_wards" };

  const { error } = await admin.from("geography_snapshot_cache" as never).upsert(
    {
      id: WARD_COUNT_ROW_ID,
      cities: result,
      total_cities: 0,
      total_users: 0,
      refreshed_at: new Date().toISOString(),
      source: "posthog",
    } as never,
    { onConflict: "id" },
  );
  if (error) return { refreshed: false, reason: `write: ${error.message}` };
  return { refreshed: true, result };
}

/**
 * Display path: the stored ward count. Falls back to this instance's last good
 * count when the read is slow or fails, and is undefined before the first
 * refresh, so the line simply leaves wards out.
 */
export async function readWardCount(): Promise<number | undefined> {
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
    if (error) return lastGoodWardCount;
    const count = parseWardCountRow(data);
    if (count !== undefined) lastGoodWardCount = count;
    return count ?? lastGoodWardCount;
  } catch {
    return lastGoodWardCount;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function parseWardCountRow(row: unknown): number | undefined {
  const stored = (row as { cities?: unknown } | null)?.cities;
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return undefined;
  const n = (stored as { totalWards?: unknown }).totalWards;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}
