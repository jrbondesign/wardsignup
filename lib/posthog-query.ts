import { TEAM_EMAIL_HOGQL_REGEX } from "@/lib/team-accounts";
import { excludedDistinctIdsSql } from "@/lib/tracking-gaps";
import { notScannerPersonSql } from "@/lib/bot-traffic";

/**
 * Read-side PostHog access (HogQL) using a personal API key with query:read scope.
 * Returns null when not configured or on any failure so callers can fall back.
 */
export async function posthogWeeklyEventCounts(
  events: string[],
  sinceIso: string,
): Promise<Record<string, Record<string, number>> | null> {
  const key = process.env.POSTHOG_PERSONAL_API_KEY;
  if (!key) return null;
  const host = process.env.POSTHOG_API_HOST ?? "https://us.posthog.com";
  const project = process.env.POSTHOG_PROJECT_ID ?? "@current";
  const list = events.map((e) => `'${e.replace(/[^a-z0-9_$]/gi, "")}'`).join(",");
  const since = sinceIso.replace(/[^0-9T:.\-Z]/g, "");
  // Weeks are Monday to Sunday in Phoenix time, same as the rest of the founder metrics page.
  const query = `select event, toString(toStartOfWeek(toTimeZone(timestamp, 'America/Phoenix'), 1)) as w, count() from events
    where event in (${list}) and timestamp >= toDateTime('${since.slice(0, 19).replace("T", " ")}', 'UTC')
      and ${excludedDistinctIdsSql()}
    group by event, w`;
  try {
    const res = await fetch(`${host}/api/projects/${project}/query/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
      cache: "no-store",
      // Falls back to database counts when slow; keeps this call inside the route's time limit.
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error("posthog query failed", res.status);
      return null;
    }
    const json = (await res.json()) as { results?: [string, string, number][] };
    const out: Record<string, Record<string, number>> = {};
    for (const [event, week, count] of json.results ?? []) {
      (out[event] ??= {})[week.slice(0, 10)] = Number(count);
    }
    return out;
  } catch (e) {
    console.error("posthog query error", e);
    return null;
  }
}

type HogQLOptions = {
  /** Give up on one attempt after this long (default: no client side limit). */
  timeoutMs?: number;
  /** Extra attempts after a 5xx or a network error. Not used after our own timeout. Default 0. */
  retries?: number;
};

/** Runs one HogQL query. Returns null when not configured or when every attempt fails. */
export async function runHogQL<T>(query: string, opts: HogQLOptions = {}): Promise<T[] | null> {
  const key = process.env.POSTHOG_PERSONAL_API_KEY;
  if (!key) return null;
  const host = process.env.POSTHOG_API_HOST ?? "https://us.posthog.com";
  const project = process.env.POSTHOG_PROJECT_ID ?? "@current";
  const attempts = 1 + Math.max(0, opts.retries ?? 0);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const last = attempt === attempts;
    try {
      const res = await fetch(`${host}/api/projects/${project}/query/`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
        cache: "no-store",
        ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
      });
      if (!res.ok) {
        console.error("posthog query failed", res.status);
        // A 4xx (bad query, bad key) will not get better on a retry.
        if (res.status < 500 || last) return null;
        continue;
      }
      const json = (await res.json()) as { results?: T[] };
      return json.results ?? [];
    } catch (e) {
      console.error("posthog query error", e);
      // Our own time limit firing means the query is too slow; a second try would just use the time again.
      if (last || (e instanceof Error && e.name === "TimeoutError")) return null;
    }
  }
  return null;
}

export type CoreWeekCounts = {
  visitors: number;
  slotSignups: number;
  peopleSigningUp: number;
  itemSignups: number;
  sheetsCreated: number;
  activeOrganizers: number;
  /**
   * The same signup counts from server events (signup_batch_created with at
   * least one saved slot, item_signup_created). Used for weeks when browser
   * tracking was down.
   */
  server?: { slotSignups: number; peopleSigningUp: number; itemSignups: number };
};

/**
 * How the visitor counts were produced:
 * - "filtered": bots and email link scanners left out (the normal case).
 * - "unfiltered": the bot filter query failed, so these counts still include
 *   bots and link scanners. Every other count is unaffected.
 * - "unavailable": even the plain visitor query failed.
 */
export type VisitorsMode = "filtered" | "unfiltered" | "unavailable";

export type CoreWeeklyPosthog = {
  visitorsMode?: VisitorsMode;
  /** Phoenix Monday (YYYY-MM-DD) to counts. */
  weeks: Record<string, CoreWeekCounts>;
  /** Phoenix Monday to the PostHog person ids active as organizers that week. */
  organizersByWeek: Record<string, string[]>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_SAFE_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+$/i;

/** Builds the HogQL team filter (exported for tests). */
export function coreTeamFilterSql(teamSheetIds: Iterable<string>, extraTeamEmails: Iterable<string>): string {
  const ids = [...teamSheetIds].filter((id) => UUID_RE.test(id)).map((id) => `'${id.toLowerCase()}'`);
  const emails = [...extraTeamEmails]
    .map((e) => e.trim().toLowerCase())
    .filter((e) => EMAIL_SAFE_RE.test(e))
    .map((e) => `'${e}'`);
  const parts = [
    `not match(lower(coalesce(toString(person.properties.email), '')), '${TEAM_EMAIL_HOGQL_REGEX}')`,
    excludedDistinctIdsSql(),
  ];
  if (emails.length) parts.push(`lower(coalesce(toString(person.properties.email), '')) not in (${emails.join(",")})`);
  if (ids.length) {
    const list = ids.join(",");
    parts.push(`lower(coalesce(toString(properties.campaign_id), '')) not in (${list})`);
    parts.push(`lower(coalesce(toString(properties.event_id), '')) not in (${list})`);
  }
  return parts.join("\n      and ");
}

/** Per query limits for the core strip: one retry, and each attempt capped so the route stays inside its time limit. */
const CORE_QUERY: HogQLOptions = { timeoutMs: 15_000, retries: 1 };
/** The bot filtered visitor query gets one attempt, then the cheap one runs. */
const VISITORS_FILTERED_QUERY: HogQLOptions = { timeoutMs: 15_000 };
const VISITORS_PLAIN_QUERY: HogQLOptions = { timeoutMs: 10_000 };

function emptyWeek(): CoreWeekCounts {
  return {
    visitors: 0,
    slotSignups: 0,
    peopleSigningUp: 0,
    itemSignups: 0,
    sheetsCreated: 0,
    activeOrganizers: 0,
    server: { slotSignups: 0, peopleSigningUp: 0, itemSignups: 0 },
  };
}

/**
 * Weekly unique visitors. Tries the bot filtered query first; if PostHog
 * times out or errors on it, falls back to the plain count (bots included)
 * so the failure only costs the filtering, never the other counts.
 */
async function coreVisitors(
  build: (filtered: boolean) => string,
): Promise<{ rows: [string, number][]; mode: VisitorsMode }> {
  const filtered = await runHogQL<[string, number]>(build(true), VISITORS_FILTERED_QUERY);
  if (filtered) return { rows: filtered, mode: "filtered" };
  console.error("posthog visitors bot filter failed, using unfiltered visitors");
  const plain = await runHogQL<[string, number]>(build(false), VISITORS_PLAIN_QUERY);
  if (plain) return { rows: plain, mode: "unfiltered" };
  return { rows: [], mode: "unavailable" };
}

/**
 * Core weekly PostHog counts for the founder metrics strip, in Phoenix Monday to
 * Sunday weeks, team and test accounts excluded (by person email and by team sheet).
 * Returns null when PostHog is not configured or the counts or organizers query fails.
 * A failed bot filter on visitors does not null the result (see VisitorsMode).
 */
export async function posthogCoreWeekly(opts: {
  sinceIso: string;
  teamSheetIds: Iterable<string>;
  extraTeamEmails?: Iterable<string>;
}): Promise<CoreWeeklyPosthog | null> {
  if (!process.env.POSTHOG_PERSONAL_API_KEY) return null;
  const since = opts.sinceIso.replace(/[^0-9T:.\-Z]/g, "").slice(0, 19).replace("T", " ");
  const team = coreTeamFilterSql(opts.teamSheetIds, opts.extraTeamEmails ?? []);
  const week = `toString(toStartOfWeek(toTimeZone(timestamp, 'America/Phoenix'), 1))`;
  // Visitors leave out bots and email link scanners (lib/bot-traffic). That
  // filter is the expensive part, so visitors run as their own query: if it
  // fails, only the bot filtering is lost and every other count is kept.
  const countsQuery = `select ${week} as w,
      countIf(event = 'signup_completed') as slot_signups,
      uniqIf(person_id, event = 'signup_completed') as people_signing_up,
      countIf(event = 'item_signup_completed') as item_signups,
      countIf(event = 'event_created') as sheets_created,
      uniqIf(person_id, event in ('user_signed_in', 'event_created', 'event_shared')) as active_organizers,
      countIf(event = 'signup_batch_created' and toInt(properties.success_count) > 0) as slot_signups_server,
      uniqIf(person_id, event = 'signup_batch_created' and toInt(properties.success_count) > 0) as people_signing_up_server,
      countIf(event = 'item_signup_created') as item_signups_server
    from events
    where timestamp >= toDateTime('${since}', 'UTC')
      and event in ('signup_completed', 'item_signup_completed', 'event_created', 'user_signed_in', 'event_shared', 'signup_batch_created', 'item_signup_created')
      and ${team}
    group by w
    order by w`;
  const visitorsQuery = (filtered: boolean) => `select ${week} as w, uniq(person_id) as visitors
    from events
    where timestamp >= toDateTime('${since}', 'UTC')
      and event = '$pageview'
      and ${team}${filtered ? `\n      and ${notScannerPersonSql({ sinceUtc: since })}` : ""}
    group by w
    order by w`;
  const organizersQuery = `select ${week} as w, toString(person_id) as pid
    from events
    where timestamp >= toDateTime('${since}', 'UTC')
      and event in ('user_signed_in', 'event_created', 'event_shared')
      and ${team}
    group by w, pid
    limit 10000`;
  const [counts, organizers, visitors] = await Promise.all([
    runHogQL<[string, number, number, number, number, number, number, number, number]>(countsQuery, CORE_QUERY),
    runHogQL<[string, string]>(organizersQuery, CORE_QUERY),
    coreVisitors(visitorsQuery),
  ]);
  if (!counts || !organizers) return null;
  const weeks: Record<string, CoreWeekCounts> = {};
  for (const [w, slot, people, items, sheets, active, slotServer, peopleServer, itemsServer] of counts) {
    weeks[String(w).slice(0, 10)] = {
      visitors: 0,
      slotSignups: Number(slot) || 0,
      peopleSigningUp: Number(people) || 0,
      itemSignups: Number(items) || 0,
      sheetsCreated: Number(sheets) || 0,
      activeOrganizers: Number(active) || 0,
      server: {
        slotSignups: Number(slotServer) || 0,
        peopleSigningUp: Number(peopleServer) || 0,
        itemSignups: Number(itemsServer) || 0,
      },
    };
  }
  // A week can have pageviews and none of the other events, so visitors may add weeks.
  for (const [w, count] of visitors.rows) {
    const key = String(w).slice(0, 10);
    (weeks[key] ??= emptyWeek()).visitors = Number(count) || 0;
  }
  const organizersByWeek: Record<string, string[]> = {};
  for (const [w, pid] of organizers) (organizersByWeek[String(w).slice(0, 10)] ??= []).push(String(pid));
  return { weeks, organizersByWeek, visitorsMode: visitors.mode };
}
