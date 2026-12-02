/**
 * Bot and link scanner visitors to leave out of the founder metrics visitor
 * count. Only browse metrics use this; signups, sign ins and server events are
 * never filtered.
 *
 * A person counts as a scanner only when ALL of these hold:
 *  1. Every $pageview they ever sent came from a known scanner network below,
 *     or PostHog's own bot detection ($virt_is_bot) flagged it.
 *  2. They never sent anything beyond passive browsing events (no signup,
 *     sign in, sheet created, survey answer, and so on).
 *  3. They have no email on their person profile.
 *  4. All their events fit inside 30 minutes on one day.
 * A real visitor who ever signs up, signs in or browses from a normal network
 * is kept.
 */

/**
 * Microsoft cloud ranges (AS8075 / AS8070) seen opening the links in our
 * emails in bursts: several new anonymous visitors from one IP within seconds,
 * no referrer, about 25 seconds each, no real actions. These are Outlook and
 * Defender Safe Links scanners. Ownership checked with RIPE and ARIN, Nov 30 2026.
 */
export const SCANNER_IP_RANGES: readonly string[] = [
  "135.232.0.0/16", // Microsoft, Boydton VA (RIPE "cloud")
  "72.145.128.0/17", // Microsoft
  "72.152.0.0/16", // Microsoft, Des Moines
  "72.153.0.0/16", // Microsoft, San Jose
  "51.54.0.0/16", // Microsoft (UK-Microsoft, AS8070), San Antonio
  "74.176.0.0/14", // Microsoft (MSFT)
];

/** Events a scanner's headless browser sends by itself. Anything else is a real action. */
export const PASSIVE_EVENTS: readonly string[] = [
  "$pageview",
  "$pageleave",
  "$web_vitals",
  "$autocapture",
  "sheet_viewed",
  "$dead_click",
  "$dead_swipe",
  "$rageclick",
  "$set",
  "$feature_flag_called",
  "$experiment_exposure",
  "survey shown",
  "$exception",
  "$recording_observed",
  "invite_card_viewed",
  "email_nudge_shown",
  "$snapshot",
];

/** Longest a scanner person's whole history may span. */
export const SCANNER_MAX_SPAN_SECONDS = 30 * 60;

const CIDR_RE = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
const EVENT_RE = /^[$A-Za-z0-9_ ]+$/;

/** HogQL: true when a $pageview came from a scanner network or PostHog flags it as a bot. */
export function scannerPageviewSql(ranges: readonly string[] = SCANNER_IP_RANGES): string {
  const ip = ranges
    .filter((r) => CIDR_RE.test(r))
    .map((r) => `isIPAddressInRange(toString(properties.$ip), '${r}')`);
  return `(properties.$virt_is_bot = true${ip.length ? ` or ${ip.join(" or ")}` : ""})`;
}

/** Default look back for the scanner subquery when the caller gives no window. */
const DEFAULT_LOOKBACK_WEEKS = 104;

/** A UTC "YYYY-MM-DD HH:MM:SS" timestamp, as built by the callers (anything else is dropped). */
const UTC_DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/**
 * HogQL subquery listing the person ids treated as bots or link scanners.
 *
 * `sinceUtc` limits the scan to the window the caller is counting (the founder
 * metrics strip passes its 13 week window) so the subquery reads far fewer
 * events than the default 104 week look back. The rule then judges each person
 * on their events inside that window.
 */
export function scannerPersonsSql(
  opts: { ranges?: readonly string[]; passiveEvents?: readonly string[]; sinceUtc?: string } = {},
): string {
  const passive = (opts.passiveEvents ?? PASSIVE_EVENTS).filter((e) => EVENT_RE.test(e)).map((e) => `'${e}'`);
  const from =
    opts.sinceUtc && UTC_DATETIME_RE.test(opts.sinceUtc)
      ? `timestamp >= toDateTime('${opts.sinceUtc}', 'UTC')`
      : `timestamp > now() - interval ${DEFAULT_LOOKBACK_WEEKS} week`;
  return `select person_id from events
      where ${from}
      group by person_id
      having countIf(event = '$pageview') > 0
        and countIf(event = '$pageview' and not ${scannerPageviewSql(opts.ranges)}) = 0
        and countIf(event not in (${passive.join(",")})) = 0
        and coalesce(toString(any(person.properties.email)), '') = ''
        and dateDiff('second', min(timestamp), max(timestamp)) <= ${SCANNER_MAX_SPAN_SECONDS}`;
}

/** HogQL condition that keeps everyone except bots and link scanners. */
export function notScannerPersonSql(opts?: Parameters<typeof scannerPersonsSql>[0]): string {
  return `person_id not in (${scannerPersonsSql(opts)})`;
}
