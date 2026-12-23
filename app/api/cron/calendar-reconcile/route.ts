import { captureServerException } from "@/lib/posthog-server";
import { NextRequest, NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase-admin";
import { syncCampaignCalendar } from "@/lib/google-calendar-sync";
import { isGcalSyncFeatureEnabled } from "@/lib/gcal-feature";
import { claimCronRun, hourBucketDate } from "@/lib/rate-limit";
import { loadEnabledCampaignIdsWithUpcomingSessions } from "@/lib/calendar-reconcile";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reconcile cron: sync enabled campaigns with future sessions.
 * Runs every 3 hours at :05 via Vercel cron (see vercel.json),
 * Bearer CRON_SECRET. GitHub Actions keeps workflow_dispatch only.
 * Hour buckets are timezone neutral (Arizona is a whole-hour UTC offset).
 * Bound to ~50 campaigns per run to stay under the 60s function limit.
 * Failed syncs (including ones that failed at signup time) are retried here; a dead
 * Google grant is marked broken once and the creator + founder are emailed.
 */
export async function GET(request: NextRequest) {
  try {
    // Verify cron secret
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) {
      return NextResponse.json(
        { error: "CRON_SECRET is not configured" },
        { status: 500 }
      );
    }

    const auth = request.headers.get("authorization")?.trim();
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!isGcalSyncFeatureEnabled()) {
      return NextResponse.json({ 
        ok: true, 
        message: "Calendar sync feature disabled",
        synced: 0 
      });
    }

    // Claim this cron run to prevent concurrent execution (one run per hour bucket; the schedule is every 3 hours)
    const claim = await claimCronRun("calendar-reconcile", hourBucketDate());
    
    if (!claim.claimed) {
      return NextResponse.json({
        ok: true,
        message: "Already ran this hour",
        synced: 0
      });
    }

    const admin = createServiceRoleClient();

    try {
      const { campaignIds, error: campaignsError } =
        await loadEnabledCampaignIdsWithUpcomingSessions(admin);

      if (campaignsError) {
        console.error("Calendar reconcile: failed to load campaigns:", campaignsError);
        return NextResponse.json(
          { error: "Failed to load campaigns" },
          { status: 500 }
        );
      }

      const results = {
        total: campaignIds.length,
        success: 0,
        failed: 0,
      };

      // Sync each campaign
      for (const campaignId of campaignIds) {
        try {
          const result = await syncCampaignCalendar(campaignId);
          if (result.success) {
            results.success++;
          } else {
            results.failed++;
            console.error(`Calendar reconcile: sync failed for ${campaignId}:`, result.error);
          }
        } catch (err) {
          results.failed++;
          console.error(`Calendar reconcile: unexpected error for ${campaignId}:`, err);
        }
      }

      return NextResponse.json({
        ok: true,
        ...results,
      });
    } catch (innerErr) {
      throw innerErr;
    }
  } catch (err) {
    console.error("Calendar reconcile cron error:", err);
    captureServerException(err, { route: "cron:calendar-reconcile" });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
