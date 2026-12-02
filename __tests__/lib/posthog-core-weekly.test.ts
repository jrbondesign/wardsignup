/**
 * posthogCoreWeekly when PostHog times out or errors: the bot filter query
 * failing must not blank the other counts, and counts/organizers get one retry.
 */
import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import { posthogCoreWeekly } from "@/lib/posthog-query";

type Reply = { status: number; results?: unknown[] } | "timeout" | "network";

/** Routes each HogQL query to a reply by which query it is, and records every call. */
function mockPosthog(replies: { counts: Reply[]; organizers: Reply[]; filtered: Reply[]; plain: Reply[] }) {
  const queue = { ...replies };
  const calls: { kind: keyof typeof queue; query: string }[] = [];
  global.fetch = jest.fn(async (_url: unknown, init?: { body?: string }) => {
    const query: string = JSON.parse(init!.body!).query.query;
    const kind: keyof typeof queue = query.includes("as pid")
      ? "organizers"
      : query.includes("as slot_signups")
        ? "counts"
        : query.includes("isIPAddressInRange")
          ? "filtered"
          : "plain";
    calls.push({ kind, query });
    const reply = queue[kind].shift() ?? { status: 500 };
    if (reply === "timeout") throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    if (reply === "network") throw new Error("socket hang up");
    return { ok: reply.status < 400, status: reply.status, json: async () => ({ results: reply.results ?? [] }) } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

const COUNTS_ROW = ["2026-10-12", 4, 3, 2, 1, 5, 4, 3, 2]; // week, then 8 counts
const VISITORS_FILTERED = { status: 200, results: [["2026-10-12", 70]] };
const VISITORS_PLAIN = { status: 200, results: [["2026-10-12", 95]] };
const OK_COUNTS = { status: 200, results: [COUNTS_ROW] };
const OK_ORGS = { status: 200, results: [["2026-10-12", "p1"]] };

const run = () => posthogCoreWeekly({ sinceIso: "2026-07-20T07:00:00Z", teamSheetIds: [] });
const kinds = (calls: { kind: string }[], k: string) => calls.filter((c) => c.kind === k).length;

describe("posthogCoreWeekly with a PostHog timeout", () => {
  const realFetch = global.fetch;
  beforeEach(() => {
    process.env.POSTHOG_PERSONAL_API_KEY = "test";
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.POSTHOG_PERSONAL_API_KEY;
    jest.restoreAllMocks();
  });

  it("healthy: bot filtered visitors, nothing retried", async () => {
    const calls = mockPosthog({ counts: [OK_COUNTS], organizers: [OK_ORGS], filtered: [VISITORS_FILTERED], plain: [] });
    const out = await run();
    expect(out!.visitorsMode).toBe("filtered");
    expect(out!.weeks["2026-10-12"]).toMatchObject({ visitors: 70, slotSignups: 4, sheetsCreated: 1, activeOrganizers: 5 });
    expect(out!.organizersByWeek["2026-10-12"]).toEqual(["p1"]);
    expect(calls).toHaveLength(3);
  });

  it("a 504 on the bot filter query keeps every other count and falls back to plain visitors", async () => {
    const calls = mockPosthog({ counts: [OK_COUNTS], organizers: [OK_ORGS], filtered: [{ status: 504 }], plain: [VISITORS_PLAIN] });
    const out = await run();
    expect(out).not.toBeNull();
    expect(out!.visitorsMode).toBe("unfiltered");
    expect(out!.weeks["2026-10-12"]).toMatchObject({
      visitors: 95,
      slotSignups: 4,
      peopleSigningUp: 3,
      itemSignups: 2,
      sheetsCreated: 1,
      activeOrganizers: 5,
    });
    expect(out!.weeks["2026-10-12"]!.server).toEqual({ slotSignups: 4, peopleSigningUp: 3, itemSignups: 2 });
    expect(out!.organizersByWeek["2026-10-12"]).toEqual(["p1"]);
    // The fallback visitor query carries no scanner subquery at all.
    expect(calls.find((c) => c.kind === "plain")!.query).not.toContain("isIPAddressInRange");
    expect(kinds(calls, "filtered")).toBe(1); // a slow bot filter is not retried
  });

  it("a client side timeout on the bot filter query also keeps the counts", async () => {
    mockPosthog({ counts: [OK_COUNTS], organizers: [OK_ORGS], filtered: ["timeout"], plain: [VISITORS_PLAIN] });
    const out = await run();
    expect(out!.visitorsMode).toBe("unfiltered");
    expect(out!.weeks["2026-10-12"]).toMatchObject({ visitors: 95, slotSignups: 4 });
  });

  it("if the plain visitor query fails too, only visitors are lost", async () => {
    mockPosthog({ counts: [OK_COUNTS], organizers: [OK_ORGS], filtered: [{ status: 504 }], plain: [{ status: 504 }] });
    const out = await run();
    expect(out).not.toBeNull();
    expect(out!.visitorsMode).toBe("unavailable");
    expect(out!.weeks["2026-10-12"]).toMatchObject({ visitors: 0, slotSignups: 4, activeOrganizers: 5 });
  });

  it("a week with pageviews but no other events still gets its visitors", async () => {
    mockPosthog({
      counts: [OK_COUNTS],
      organizers: [OK_ORGS],
      filtered: [{ status: 200, results: [["2026-10-05", 12], ["2026-10-12", 70]] }],
      plain: [],
    });
    const out = await run();
    expect(out!.weeks["2026-10-05"]).toMatchObject({ visitors: 12, slotSignups: 0, sheetsCreated: 0 });
  });

  it("retries the counts query once after a 504", async () => {
    const calls = mockPosthog({
      counts: [{ status: 504 }, OK_COUNTS],
      organizers: [OK_ORGS],
      filtered: [VISITORS_FILTERED],
      plain: [],
    });
    const out = await run();
    expect(out).not.toBeNull();
    expect(out!.weeks["2026-10-12"]!.slotSignups).toBe(4);
    expect(kinds(calls, "counts")).toBe(2);
  });

  it("retries the organizers query once after a network error", async () => {
    const calls = mockPosthog({ counts: [OK_COUNTS], organizers: ["network", OK_ORGS], filtered: [VISITORS_FILTERED], plain: [] });
    const out = await run();
    expect(out!.organizersByWeek["2026-10-12"]).toEqual(["p1"]);
    expect(kinds(calls, "organizers")).toBe(2);
  });

  it("returns null (the banner case) only when counts really fail after the retry", async () => {
    const calls = mockPosthog({
      counts: [{ status: 504 }, { status: 504 }],
      organizers: [OK_ORGS],
      filtered: [VISITORS_FILTERED],
      plain: [],
    });
    expect(await run()).toBeNull();
    expect(kinds(calls, "counts")).toBe(2);
  });

  it("returns null when organizers really fail", async () => {
    mockPosthog({ counts: [OK_COUNTS], organizers: [{ status: 504 }, { status: 504 }], filtered: [VISITORS_FILTERED], plain: [] });
    expect(await run()).toBeNull();
  });

  it("does not retry a 4xx or a client side timeout", async () => {
    const a = mockPosthog({ counts: [{ status: 401 }, OK_COUNTS], organizers: [OK_ORGS], filtered: [VISITORS_FILTERED], plain: [] });
    expect(await run()).toBeNull();
    expect(kinds(a, "counts")).toBe(1);
    const b = mockPosthog({ counts: ["timeout", OK_COUNTS], organizers: [OK_ORGS], filtered: [VISITORS_FILTERED], plain: [] });
    expect(await run()).toBeNull();
    expect(kinds(b, "counts")).toBe(1);
  });

  it("makes no requests when PostHog is not configured", async () => {
    delete process.env.POSTHOG_PERSONAL_API_KEY;
    const calls = mockPosthog({ counts: [], organizers: [], filtered: [], plain: [] });
    expect(await run()).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
