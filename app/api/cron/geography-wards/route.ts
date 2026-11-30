import { captureServerException } from "@/lib/posthog-server";
import { NextRequest, NextResponse } from "next/server";
import { claimCronRun } from "@/lib/rate-limit";
import { phoenixDayStartUtc, phoenixHour } from "@/lib/phoenix-time";
import { refreshWardCount } from "@/lib/geography-wards";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Runs after the 8 AM Arizona city refresh, so both counts cover the same day. */
const WARD_REFRESH_EARLIEST_PHOENIX_HOUR = 8;

/**
 * Daily ward count for the line above the public map.
 * Scheduled hourly (vercel.json "20 * * * *") but does real work once per
 * Phoenix day: the first run at or after 8 AM Arizona claims the day, so the
 * count refreshes about 20 minutes after the cities and people counts.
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

  const claim = await claimCronRun("geography-wards", phoenixDayStartUtc());
  if (!claim.claimed) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: claim.reason ?? "already_claimed_today",
    });
  }

  try {
    const result = await refreshWardCount();
    if (!result.refreshed) {
      return NextResponse.json({ ok: true, skipped: true, reason: result.reason });
    }
    return NextResponse.json({ ok: true, refreshed: true, ...result.result });
  } catch (err) {
    console.error("geography-wards cron:", err);
    captureServerException(err, { route: "cron:geography-wards" });
    return NextResponse.json({ error: "Ward count refresh failed" }, { status: 500 });
  }
}
