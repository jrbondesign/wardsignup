import type { SupabaseClient, User } from "@supabase/supabase-js";
import { founderNotifySkipEmails } from "@/lib/founder-notify";
import {
  computeRealWards,
  type OrgWithAttribution,
  type WardCampaign,
} from "@/lib/new-wards";
import { fetchAllRows } from "@/lib/supabase-paging";
import { isTeamEmail } from "@/lib/team-accounts";

/** Paginate through all auth users (Supabase default page size is 1000). */
export async function listAllAuthUsers(
  admin: SupabaseClient,
): Promise<{ users: User[]; complete: boolean }> {
  const all: User[] = [];
  let page = 1;
  const perPage = 1000;
  const maxPages = 100;
  let complete = true;
  for (;;) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const batch = data.users ?? [];
    all.push(...batch);
    if (batch.length < perPage) break;
    page += 1;
    if (page > maxPages) {
      console.warn(
        `metrics: listUsers stopped at ${maxPages * perPage} accounts (safety cap)`,
      );
      complete = false;
      break;
    }
  }
  return { users: all, complete };
}

/** One counted ward, with what is needed to place it on the map. */
export interface RealWard {
  orgId: string;
  /**
   * Current owner first, then the original creator, leaving out team and test
   * accounts (a ward a founder set up and handed to a real leader must not be
   * placed where the founder lives).
   */
  ownerIds: string[];
  /** Published, non team sheets (campaigns with a session) in the ward. */
  sheetIds: string[];
}

type SheetRow = WardCampaign & { created_by: string | null; user_email: string | null };

/**
 * Every ward founder metrics counts as "Total wards", for the public map.
 * Loads the same rows the metrics route does and hands them to the same
 * computeRealWards rule (published sheet, owner not a team or test account).
 * Returns null when the team check cannot be trusted (auth users not fully
 * listed), so a partial list is never published as the ward count.
 */
export async function fetchRealWards(admin: SupabaseClient): Promise<RealWard[] | null> {
  const [orgs, sheets, sessionRows, auth] = await Promise.all([
    fetchAllRows<OrgWithAttribution>(
      () =>
        admin
          .from("organizations")
          .select("id, first_touch_utm_source, first_touch_utm_medium, first_touch_utm_campaign, first_touch_ref, created_by, owner_id"),
      { label: "map wards: organizations" },
    ),
    fetchAllRows<SheetRow>(
      () => admin.from("campaigns").select("id, created_at, created_by, user_email, organization_id"),
      { label: "map wards: campaigns" },
    ),
    fetchAllRows<{ campaign_id: string }>(
      () => admin.from("sessions").select("campaign_id"),
      { label: "map wards: sessions.campaign_id" },
    ),
    listAllAuthUsers(admin),
  ]);
  if (!auth.complete) return null;

  const skipEmails = founderNotifySkipEmails();
  const emailByUserId = new Map(auth.users.map((u) => [u.id, u.email ?? null]));
  const isTeam = (e: string | null | undefined) => isTeamEmail(e, skipEmails);
  const { wards } = computeRealWards({
    orgs,
    sheets,
    campaignsWithSessions: new Set(sessionRows.map((s) => s.campaign_id)),
    emailByUserId,
    isTeam,
  });
  return [...wards.entries()].map(([orgId, w]) => ({
    orgId,
    ownerIds: [...new Set([w.orgData.owner_id, w.orgData.created_by])].filter(
      (id): id is string => Boolean(id) && !isTeam(emailByUserId.get(id as string)),
    ),
    sheetIds: w.sheetIds,
  }));
}
