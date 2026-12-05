import { captureServerException } from "@/lib/posthog-server";
import { NextRequest, NextResponse } from "next/server";
import { claimCronRun } from "@/lib/rate-limit";
import { phoenixDayStartUtc, phoenixHour } from "@/lib/phoenix-time";
import { refreshWardCount } from "@/lib/geography-wards";
import { refreshGeographyCacheFromPostHog } from "@/lib/geography-cache";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Runs after the 8 AM Arizona city refresh, so both counts cover the same day. */
const WARD_REFRESH_EARLIEST_PHOENIX_HOUR = 8;

/**
 * One time rerun of the city refresh so the stored city and people totals
 * switch to the uncapped numbers without waiting for the next 8 AM run.
 * The fixed bucket means the first cron run after deploy claims it and every
 * later run skips it. Safe to delete once it has run.
 */
const CITY_TOTALS_BACKFILL_JOB = "geography-true-totals-backfill";
const CITY_TOTALS_BACKFILL_BUCKET = new Date("2026-11-30T07:00:00.000Z");

async function runCityTotalsBackfillOnce() {
  const claim = await claimCronRun(CITY_TOTALS_BACKFILL_JOB, CITY_TOTALS_BACKFILL_BUCKET);
  if (!claim.claimed) return { ran: false as const };
  try {
    const result = await refreshGeographyCacheFromPostHog();
    return {
      ran: true as const,
      refreshed: result.refreshed,
      totalCities: result.totalCities,
      totalUsers: result.totalUsers,
      reason: result.reason,
    };
  } catch (err) {
    console.error("geography-wards cron: city totals backfill:", err);
    captureServerException(err, { route: "cron:geography-wards:city-totals-backfill" });
    return { ran: true as const, refreshed: false, reason: "error" };
  }
}

/**
 * One time rerun of the ward refresh so the map switches to every ward, all
 * time (the founder metrics rule, with ward pins) on the first cron run after
 * deploy instead of waiting for the next 8 AM run. Same pattern as the city
 * totals job above. Safe to delete once it has run.
 */
const ALL_WARDS_BACKFILL_JOB = "geography-all-wards-backfill";
const ALL_WARDS_BACKFILL_BUCKET = new Date("2026-12-05T07:00:00.000Z");

async function runAllWardsBackfillOnce() {
  const claim = await claimCronRun(ALL_WARDS_BACKFILL_JOB, ALL_WARDS_BACKFILL_BUCKET);
  if (!claim.claimed) return { ran: false as const };
  try {
    const result = await refreshWardCount();
    return result.refreshed
      ? ({ ran: true as const, refreshed: true, ...result.result })
      : ({ ran: true as const, refreshed: false, reason: result.reason });
  } catch (err) {
    console.error("geography-wards cron: all wards backfill:", err);
    captureServerException(err, { route: "cron:geography-wards:all-wards-backfill" });
    return { ran: true as const, refreshed: false, reason: "error" };
  }
}

/**
 * Daily ward count for the line above the public map.
 * Scheduled hourly (vercel.json "20 * * * *") but does real work once per
 * Phoenix day: the first run at or after 8 AM Arizona claims the day, so the
 * count refreshes about 20 minutes after the cities and people counts. The
 * count is every ward, all time, placed by city (see lib/geography-wards).
 * Secured with Authorization: Bearer CRON_SECRET.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 500 });
  }
  const auth = request.headers.get("authorization")?.trim();
  if (auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (phoenixHour() < WARD_REFRESH_EARLIEST_PHOENIX_HOUR) {
    return NextResponse.json({ ok: true, skipped: true, reason: "before_daily_refresh" });
  }

  const backfill = await runCityTotalsBackfillOnce();
  const wardsBackfill = await runAllWardsBackfillOnce();
  const extra = {
    ...(backfill.ran ? { cityTotalsBackfill: backfill } : {}),
    ...(wardsBackfill.ran ? { allWardsBackfill: wardsBackfill } : {}),
  };

  const claim = await claimCronRun("geography-wards", phoenixDayStartUtc());
  if (!claim.claimed) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: claim.reason ?? "already_claimed_today",
      ...extra,
    });
  }

  try {
    const result = await refreshWardCount();
    if (!result.refreshed) {
      return NextResponse.json({ ok: true, skipped: true, reason: result.reason, ...extra });
    }
    return NextResponse.json({ ok: true, refreshed: true, ...result.result, ...extra });
  } catch (err) {
    console.error("geography-wards cron:", err);
    captureServerException(err, { route: "cron:geography-wards" });
    return NextResponse.json({ error: "Ward count refresh failed" }, { status: 500 });
  }
}
