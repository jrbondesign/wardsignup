import { NextRequest, NextResponse } from "next/server";
import { getAuthFromRequest } from "@/lib/auth";
import { getBrandFromHost } from "@/lib/brand";
import { campaignMatchesHostBrand } from "@/lib/campaign-brand-guard";
import { userCanAdminCampaign } from "@/lib/campaign-access";
import { sanitizeOrganizerSignups } from "@/lib/flyer-calendar";
import type { Campaign } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * GET: names for the organizer flyer. Auth: accepted member of the event's organization.
 * Returns only id, session_id, member_name, signup_note, guest_names. Never email,
 * phone, or cancel tokens.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: eventId } = await params;
    const auth = await getAuthFromRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.message }, { status: auth.status });
    }
    const { supabase, user } = auth;

    const { data: event, error: eventError } = await supabase
      .from("campaigns")
      .select("id, organization_id, brand_id")
      .eq("id", eventId)
      .single();
    if (eventError || !event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }

    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    if (!campaignMatchesHostBrand((event as Campaign).brand_id, getBrandFromHost(host))) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }

    if (!(await userCanAdminCampaign(supabase, user, event as Campaign))) {
      return NextResponse.json({ error: "You do not have permission" }, { status: 403 });
    }

    const { data, error } = await supabase
      .from("signups")
      .select("id, session_id, member_name, signup_note, guest_names, signed_up_at")
      .eq("campaign_id", eventId)
      .order("signed_up_at", { ascending: true })
      .order("id", { ascending: true });
    if (error) {
      return NextResponse.json({ error: "Could not load signups" }, { status: 500 });
    }

    return NextResponse.json(
      { signups: sanitizeOrganizerSignups(data) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    console.error("GET flyer-signups:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
