import { teamSheetIds, type SheetForTeamCheck } from "@/lib/team-accounts";

/**
 * New wards: a ward (organization) counts from its first published sheet, meaning the
 * earliest campaign in that org with at least one session (slot). Team / test sheets
 * are skipped.
 */

export type OrgWithAttribution = {
  id: string;
  first_touch_utm_source: string | null;
  first_touch_utm_medium: string | null;
  first_touch_utm_campaign: string | null;
  first_touch_ref: string | null;
  created_by: string;
  owner_id: string | null;
};

export type WardCampaign = { id: string; organization_id: string | null; created_at: string };

export function computeWardFirstEvents(opts: {
  orgs: OrgWithAttribution[];
  campaigns: WardCampaign[];
  /** Campaign ids that have at least one session. */
  campaignsWithSessions: Set<string>;
  teamSheets: Set<string>;
}): Map<string, { date: string; orgData: OrgWithAttribution; sheetIds: string[] }> {
  const orgById = new Map(opts.orgs.map((o) => [o.id, o]));
  const orgFirstEventMap = new Map<
    string,
    { date: string; orgData: OrgWithAttribution; sheetIds: string[] }
  >();
  for (const campaign of opts.campaigns) {
    if (!opts.campaignsWithSessions.has(campaign.id)) continue;
    const orgId = campaign.organization_id;
    if (!orgId) continue;

    const existing = orgFirstEventMap.get(orgId);
    if (!existing || campaign.created_at < existing.date) {
      const orgData = orgById.get(orgId);
      if (!orgData) continue;

      // Team ward: its current owner is a team or test account.
      if (opts.teamSheets.has(campaign.id)) continue;

      orgFirstEventMap.set(orgId, { date: campaign.created_at, orgData, sheetIds: [] });
    }
  }
  // The published, non team sheets behind each counted ward (used to place a
  // ward on the map; never changes which wards count).
  for (const campaign of opts.campaigns) {
    if (!opts.campaignsWithSessions.has(campaign.id)) continue;
    if (opts.teamSheets.has(campaign.id)) continue;
    const ward = campaign.organization_id ? orgFirstEventMap.get(campaign.organization_id) : undefined;
    if (ward) ward.sheetIds.push(campaign.id);
  }
  return orgFirstEventMap;
}

/**
 * The one definition of a counted ward, shared by founder metrics ("Total
 * wards") and the public map: an organization with at least one published
 * sheet (a sheet with a session) whose current owner is not a team or test
 * account. Callers load the rows; this applies the rule.
 */
export function computeRealWards(opts: {
  orgs: OrgWithAttribution[];
  /** Every sheet, with or without an organization. */
  sheets: ReadonlyArray<SheetForTeamCheck & { created_at: string }>;
  /** Campaign ids that have at least one session. */
  campaignsWithSessions: Set<string>;
  emailByUserId: ReadonlyMap<string, string | null | undefined>;
  isTeam: (email: string | null | undefined) => boolean;
  /** Sheets with an organization; defaults to the ones in `sheets`. */
  campaigns?: WardCampaign[];
}) {
  const wardOwnerById = new Map(opts.orgs.map((o) => [o.id, o.owner_id ?? o.created_by ?? null]));
  const teamSheets = teamSheetIds({
    sheets: opts.sheets,
    wardOwnerById,
    emailByUserId: opts.emailByUserId,
    isTeam: opts.isTeam,
  });
  const wards = computeWardFirstEvents({
    orgs: opts.orgs,
    campaigns:
      opts.campaigns ??
      opts.sheets
        .filter((s) => s.organization_id)
        .map((s) => ({ id: s.id, organization_id: s.organization_id ?? null, created_at: s.created_at })),
    campaignsWithSessions: opts.campaignsWithSessions,
    teamSheets,
  });
  return { wards, teamSheets };
}
