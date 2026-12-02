/**
 * The scanner rule runs as HogQL in PostHog. These tests check the SQL carries
 * every guard, and walk the same rule (same constants) over example people so
 * the "real user kept" cases are spelled out.
 */
import { describe, it, expect, jest, afterEach } from "@jest/globals";
import {
  PASSIVE_EVENTS,
  SCANNER_IP_RANGES,
  SCANNER_MAX_SPAN_SECONDS,
  notScannerPersonSql,
  scannerPageviewSql,
  scannerPersonsSql,
} from "@/lib/bot-traffic";

type Ev = { event: string; ip: string; t: number; bot?: boolean };
type Person = { email?: string; events: Ev[] };

function ipInCidr(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const toInt = (s: string) => s.split(".").reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (toInt(ip) & mask) === (toInt(base!) & mask);
}

/** Same four conditions as scannerPersonsSql, in plain code. */
function isScanner(p: Person): boolean {
  const pvs = p.events.filter((e) => e.event === "$pageview");
  if (pvs.length === 0) return false;
  if (!pvs.every((e) => e.bot || SCANNER_IP_RANGES.some((r) => ipInCidr(e.ip, r)))) return false;
  if (p.events.some((e) => !PASSIVE_EVENTS.includes(e.event))) return false;
  if (p.email) return false;
  const ts = p.events.map((e) => e.t);
  return Math.max(...ts) - Math.min(...ts) <= SCANNER_MAX_SPAN_SECONDS;
}

const MS = "135.232.20.49";
const HOME = "73.98.210.96";
const scannerVisit: Ev[] = [
  { event: "$pageview", ip: MS, t: 0 },
  { event: "$web_vitals", ip: MS, t: 5 },
  { event: "$exception", ip: MS, t: 20 },
  { event: "$pageleave", ip: MS, t: 25 },
];

describe("link scanner rule", () => {
  it("excludes a Safe Links scanner visit and a PostHog flagged bot", () => {
    expect(isScanner({ events: scannerVisit })).toBe(true);
    expect(isScanner({ events: [{ event: "$pageview", ip: "180.153.236.251", t: 0, bot: true }] })).toBe(true);
  });

  it("keeps a real user who signs in or signs up from a Microsoft IP", () => {
    expect(isScanner({ events: [...scannerVisit, { event: "user_signed_in", ip: MS, t: 30 }] })).toBe(false);
    expect(isScanner({ events: [...scannerVisit, { event: "signup_completed", ip: MS, t: 30 }] })).toBe(false);
    expect(isScanner({ events: [...scannerVisit, { event: "signup_form_started", ip: MS, t: 30 }] })).toBe(false);
  });

  it("keeps a real user who only browses from a home network", () => {
    expect(isScanner({ events: [{ event: "$pageview", ip: HOME, t: 0 }, { event: "sheet_viewed", ip: HOME, t: 2 }] })).toBe(false);
    // Once from a scanner range, once from home: still a person.
    expect(isScanner({ events: [...scannerVisit, { event: "$pageview", ip: HOME, t: 60 }] })).toBe(false);
  });

  it("keeps known people and anyone who comes back later", () => {
    expect(isScanner({ email: "member@example.com", events: scannerVisit })).toBe(false);
    expect(isScanner({ events: [...scannerVisit, { event: "$pageview", ip: MS, t: 2 * 24 * 3600 }] })).toBe(false);
  });

  it("does not touch people with no pageviews (server events only)", () => {
    expect(isScanner({ events: [{ event: "signup_batch_created", ip: MS, t: 0 }] })).toBe(false);
  });
});

describe("scanner SQL", () => {
  const sql = scannerPersonsSql();

  it("encodes every guard", () => {
    expect(sql).toContain("countIf(event = '$pageview') > 0");
    expect(sql).toContain(`countIf(event = '$pageview' and not ${scannerPageviewSql()}) = 0`);
    expect(sql).toContain("properties.$virt_is_bot = true");
    for (const r of SCANNER_IP_RANGES) expect(sql).toContain(`isIPAddressInRange(toString(properties.$ip), '${r}')`);
    expect(sql).toContain(`countIf(event not in (${PASSIVE_EVENTS.map((e) => `'${e}'`).join(",")})) = 0`);
    expect(sql).toContain("coalesce(toString(any(person.properties.email)), '') = ''");
    expect(sql).toContain(`<= ${SCANNER_MAX_SPAN_SECONDS}`);
    expect(notScannerPersonSql()).toBe(`person_id not in (${sql})`);
  });

  it("never lets odd strings into the query", () => {
    const bad = scannerPersonsSql({ ranges: ["1.2.3.0/24", "x') or 1=1 --"], passiveEvents: ["$pageview", "a'); drop"] });
    expect(bad).toContain("'1.2.3.0/24'");
    expect(bad).not.toContain("1=1");
    expect(bad).not.toContain("drop");
  });

  it("only treats passive browsing events as scanner activity", () => {
    for (const real of ["signup_completed", "signup_batch_created", "user_signed_in", "event_created", "item_signup_created", "login_google_initiated", "$identify", "survey sent"]) {
      expect(PASSIVE_EVENTS).not.toContain(real);
    }
  });
});

describe("founder metrics PostHog query", () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.POSTHOG_PERSONAL_API_KEY;
  });

  it("filters scanners out of visitors only, in its own query, leaving signups and organizers alone", async () => {
    process.env.POSTHOG_PERSONAL_API_KEY = "test";
    const queries: string[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: { body?: string }) => {
      queries.push(JSON.parse(init!.body!).query.query);
      return { ok: true, json: async () => ({ results: [] }) } as Response;
    }) as unknown as typeof fetch;
    const { posthogCoreWeekly } = await import("@/lib/posthog-query");
    await posthogCoreWeekly({ sinceIso: "2026-09-01T00:00:00Z", teamSheetIds: [] });
    const scoped = notScannerPersonSql({ sinceUtc: "2026-09-01 00:00:00" });
    const visitors = queries.find((q) => q.includes("as visitors"))!;
    expect(visitors).toContain(scoped);
    expect(visitors.split(scoped).length).toBe(2);
    // The scanner scan reads the same window as the count, not 104 weeks.
    expect(visitors).not.toContain("104 week");
    expect(visitors).toContain("timestamp >= toDateTime('2026-09-01 00:00:00', 'UTC')");
    const counts = queries.find((q) => q.includes("as slot_signups"))!;
    expect(counts).not.toContain("isIPAddressInRange");
    expect(counts).not.toContain("$pageview");
    expect(counts).toContain("countIf(event = 'signup_completed') as slot_signups");
    const organizers = queries.find((q) => q.includes("as pid"))!;
    expect(organizers).not.toContain("isIPAddressInRange");
  });
});

describe("scanner window", () => {
  it("defaults to 104 weeks and scopes to a given UTC start", () => {
    expect(scannerPersonsSql()).toContain("timestamp > now() - interval 104 week");
    const scoped = scannerPersonsSql({ sinceUtc: "2026-09-01 00:00:00" });
    expect(scoped).toContain("timestamp >= toDateTime('2026-09-01 00:00:00', 'UTC')");
    expect(scoped).not.toContain("104 week");
  });

  it("ignores a malformed start so nothing odd reaches the query", () => {
    const bad = scannerPersonsSql({ sinceUtc: "2026-09-01') or 1=1 --" });
    expect(bad).not.toContain("1=1");
    expect(bad).toContain("104 week");
  });
});
