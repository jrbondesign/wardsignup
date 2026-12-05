/**
 * @jest-environment node
 */
const mockClaim = jest.fn();
const mockRefresh = jest.fn();
jest.mock("@/lib/rate-limit", () => ({ claimCronRun: (...a: unknown[]) => mockClaim(...a) }));
jest.mock("@/lib/geography-wards", () => ({ refreshWardCount: () => mockRefresh() }));
const mockCityRefresh = jest.fn();
jest.mock("@/lib/geography-cache", () => ({
  refreshGeographyCacheFromPostHog: () => mockCityRefresh(),
}));
jest.mock("@/lib/posthog-server", () => ({ captureServerException: jest.fn() }));

import { GET } from "@/app/api/cron/geography-wards/route";
import { NextRequest } from "next/server";
import vercel from "@/vercel.json";

const req = (auth = "Bearer s3cret") =>
  new NextRequest("http://localhost/api/cron/geography-wards", { headers: { authorization: auth } });

describe("geography-wards cron", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "s3cret";
    mockClaim.mockReset().mockResolvedValue({ claimed: true });
    mockCityRefresh.mockReset().mockResolvedValue({ refreshed: true, totalCities: 1, totalUsers: 1 });
    mockRefresh.mockReset().mockResolvedValue({
      refreshed: true,
      result: { totalWards: 12, plottedWards: 9, placedByOrganizer: 2, placedBySheet: 7 },
    });
  });
  afterEach(() => jest.useRealTimers());

  it("reruns the city refresh exactly once so the uncapped totals land without waiting a day", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-30T21:20:00Z"), doNotFake: ["nextTick", "setImmediate"] });
    mockCityRefresh.mockReset().mockResolvedValue({ refreshed: true, totalCities: 202, totalUsers: 1015 });
    mockClaim.mockImplementation(async (job: string) =>
      job === "geography-true-totals-backfill" ? { claimed: true } : { claimed: false },
    );
    const first = await (await GET(req())).json();
    expect(mockClaim).toHaveBeenCalledWith(
      "geography-true-totals-backfill",
      new Date("2026-11-30T07:00:00.000Z"),
    );
    expect(mockCityRefresh).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ cityTotalsBackfill: { ran: true, refreshed: true, totalCities: 202 } });

    mockClaim.mockResolvedValue({ claimed: false });
    const second = await (await GET(req())).json();
    expect(mockCityRefresh).toHaveBeenCalledTimes(1);
    expect(second.cityTotalsBackfill).toBeUndefined();
  });

  it("reruns the ward refresh exactly once so every ward shows without waiting a day", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-05T23:20:00Z"), doNotFake: ["nextTick", "setImmediate"] });
    mockClaim.mockImplementation(async (job: string) =>
      job === "geography-all-wards-backfill" ? { claimed: true } : { claimed: false },
    );
    const first = await (await GET(req())).json();
    expect(mockClaim).toHaveBeenCalledWith(
      "geography-all-wards-backfill",
      new Date("2026-12-05T07:00:00.000Z"),
    );
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ allWardsBackfill: { ran: true, refreshed: true, totalWards: 12 } });

    mockClaim.mockResolvedValue({ claimed: false });
    const second = await (await GET(req())).json();
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(second.allWardsBackfill).toBeUndefined();
  });

  it("is scheduled hourly", () => {
    expect(vercel.crons).toContainEqual({ path: "/api/cron/geography-wards", schedule: "20 * * * *" });
  });

  it("rejects a missing secret", async () => {
    const res = await GET(req("Bearer nope"));
    expect(res.status).toBe(401);
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("waits until after the 8 AM Arizona city refresh", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-30T14:20:00Z"), doNotFake: ["nextTick", "setImmediate"] }); // 7:20 AM
    const res = await GET(req());
    expect(await res.json()).toMatchObject({ skipped: true, reason: "before_daily_refresh" });
    expect(mockClaim).not.toHaveBeenCalled();
  });

  it("claims the Phoenix day once and refreshes", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-30T15:20:00Z"), doNotFake: ["nextTick", "setImmediate"] }); // 8:20 AM
    const res = await GET(req());
    expect(mockClaim).toHaveBeenCalledWith("geography-wards", new Date("2026-11-30T07:00:00.000Z"));
    expect(await res.json()).toMatchObject({ refreshed: true, totalWards: 12 });
  });

  it("skips when the day is already claimed", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-30T20:20:00Z"), doNotFake: ["nextTick", "setImmediate"] });
    mockClaim.mockResolvedValue({ claimed: false, reason: "already_claimed_today" });
    const res = await GET(req());
    expect(await res.json()).toMatchObject({ skipped: true });
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
