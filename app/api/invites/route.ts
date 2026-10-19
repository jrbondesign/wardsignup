import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import {
  getBrandFromHost,
  inviteEmailFrom,
  publicSiteOriginAndBrandForCampaign,
} from "@/lib/brand";
import { getAuthFromRequest } from "@/lib/auth";
import { userCanAdminCampaign } from "@/lib/campaign-access";
import { escapeHtml } from "@/lib/html-escape";
import { isAppEmailInvitesEnabled } from "@/lib/limits";
import type { Campaign, Database } from "@/lib/types";
import { hasEmailProviderConfigured } from "@/lib/email-deliver";
import { consumeEmailKeyRate, sendGuardedEmail } from "@/lib/email-send";
import { cutoverOperationKey } from "@/lib/email-operation-key";
import { isBrevoCutoverEnabled } from "@/lib/email-cutover-config";
import { createServiceRoleClient } from "@/lib/supabase-admin";
import { consumeActionRate } from "@/lib/rate-limit";
import { getPostHogClient } from "@/lib/posthog-server";
import { withUtm } from "@/lib/utm";
import { isEventCoverUrl } from "@/lib/event-media";
import { isCoverImageEnabledForOrgOrFlag } from "@/lib/org-feature-gates";

type EventInviteInsert = Database["public"]["Tables"]["event_invites"]["Insert"];

export async function POST(request: NextRequest) {
  try {
    const host =
      request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    const hostBrand = getBrandFromHost(host);

    if (!isAppEmailInvitesEnabled()) {
      return NextResponse.json(
        { error: "Sending invitations from the app isn't available right now. Share your event link instead." },
        { status: 403 }
      );
    }
    const auth = await getAuthFromRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.message }, { status: auth.status });
    }
    const { supabase, user } = auth;

    const body = await request.json();
    const { event_id, invitee_email, invitee_name, message } = body;

    if (!event_id || !invitee_email) {
      return NextResponse.json(
        { error: "Event ID and invitee email are required" },
        { status: 400 }
      );
    }
    if (
      typeof invitee_email !== "string" ||
      invitee_email.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invitee_email.trim())
    ) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }
    if (typeof message === "string" && message.length > 1000) {
      return NextResponse.json(
        { error: "Message is too long (1000 characters max)" },
        { status: 400 },
      );
    }
    const inviteeEmailLower = invitee_email.trim().toLowerCase();

    // Per-IP and per-sender hourly limits — this endpoint emails arbitrary
    // addresses, so it must never be unbounded.
    const ipRate = await consumeActionRate("invite_send", request, 30);
    if (!ipRate.allowed) {
      return NextResponse.json(
        { error: "Too many invites. Please try again later." },
        { status: 429 },
      );
    }

    // Verify user owns this event
    const { data: event, error: eventError } = await supabase
      .from("campaigns")
      .select("*")
      .eq("id", event_id)
      .single();

    if (eventError || !event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }

    const eventRow = event as Campaign;

    if (eventRow.brand_id && eventRow.brand_id !== hostBrand.id) {
      return NextResponse.json(
        {
          error:
            "Open this site on the same domain as the event to send invites (or use the share link instead).",
        },
        { status: 403 },
      );
    }

    if (!(await userCanAdminCampaign(supabase, user, eventRow))) {
      return NextResponse.json(
        { error: "You do not have permission to invite to this event" },
        { status: 403 }
      );
    }

    const { siteOrigin, brand: campaignBrand } = publicSiteOriginAndBrandForCampaign(
      eventRow as { brand_id?: string | null; public_host?: string | null },
    );
    if (!hasEmailProviderConfigured(campaignBrand)) {
      return NextResponse.json(
        { error: "Email is not configured for this site." },
        { status: 503 },
      );
    }

    // Per-sender cap (20 invites/hour across all their events) and dedupe:
    // the same address can be invited to the same event at most once per day.
    const senderUnderCap = await consumeEmailKeyRate(
      "invite_sender",
      `invite-sender:${user.id}`,
      20,
    );
    if (!senderUnderCap) {
      return NextResponse.json(
        { error: "Invite limit reached for this hour. Please try again later." },
        { status: 429 },
      );
    }
    const gateOn = isBrevoCutoverEnabled();
    let invite: {
      id: string;
      campaign_id?: string;
      inviter_id?: string;
      invitee_email?: string;
      invitee_name?: string | null;
      message?: string | null;
    };
    let inviteHolder: string | null = null;
    let inviteAdmin: ReturnType<typeof createServiceRoleClient> | null = null;
    if (gateOn) {
      // The row id is the operation. A replay and a concurrent request share
      // it. A new row after 24 hours is a later invite, not a duplicate.
      inviteHolder = randomUUID();
      inviteAdmin = createServiceRoleClient();
      const { data, error } = await inviteAdmin.rpc("claim_event_invite", {
        p_campaign_id: event_id,
        p_email: inviteeEmailLower,
        p_inviter_id: user.id,
        p_name: typeof invitee_name === "string" ? invitee_name : null,
        p_message: typeof message === "string" ? message : null,
        p_holder: inviteHolder,
      } as never);
      const claim = data as { result?: string; id?: string } | null;
      if (error || !claim?.result) {
        console.error("claim_event_invite failed:", error);
        return NextResponse.json(
          { error: "The invite could not be started. Please try again later.", retryable: true },
          { status: 503 },
        );
      }
      if (claim.result === "recent") {
        return NextResponse.json(
          { error: "This person was already invited to this event in the last 24 hours." },
          { status: 409 },
        );
      }
      if (claim.result === "busy") {
        return NextResponse.json(
          { error: "An invite to this person is already being sent." },
          { status: 409 },
        );
      }
      if ((claim.result !== "created" && claim.result !== "retry") || !claim.id) {
        return NextResponse.json(
          { error: "The invite could not be started. Please try again later.", retryable: true },
          { status: 503 },
        );
      }
      invite = {
        id: claim.id,
        campaign_id: event_id,
        inviter_id: user.id,
        invitee_email: inviteeEmailLower,
        invitee_name: invitee_name || null,
        message: message || null,
      };
    } else {
      const { data: recentDup } = await supabase
        .from("event_invites")
        .select("id")
        .eq("campaign_id", event_id)
        .eq("invitee_email", inviteeEmailLower)
        .gte("sent_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
        .limit(1);
      if (recentDup?.length) {
        return NextResponse.json(
          { error: "This person was already invited to this event in the last 24 hours." },
          { status: 409 },
        );
      }

      const inviteRow: EventInviteInsert = {
        campaign_id: event_id,
        inviter_id: user.id,
        invitee_email: inviteeEmailLower,
        invitee_name: invitee_name || null,
        message: message || null,
        sent_at: new Date().toISOString(),
      };

      const { data: inserted, error: insertError } = await supabase
        .from("event_invites")
        .insert(inviteRow as never)
        .select()
        .single();

      if (insertError || !inserted) {
        console.error("Error creating invite:", insertError);
        return NextResponse.json(
          { error: "Failed to create invite" },
          { status: 500 }
        );
      }
      invite = inserted as { id: string };
    }

    // Send email invitation (links + from-address match stored campaign brand/host)
    {
      const eventUrl = `${siteOrigin}/event/${event_id}`;
      
      // Add UTM tracking to invite email links
      const eventUrlWithUtm = withUtm(eventUrl, {
        utm_source: 'invite_email',
        utm_medium: 'email',
        utm_campaign: 'invite'
      });
      
      const evName = escapeHtml(eventRow.name);
      const invName =
        typeof invitee_name === "string" && invitee_name.trim()
          ? escapeHtml(invitee_name.trim())
          : "";
      const msgEsc =
        typeof message === "string" && message.trim()
          ? escapeHtml(message.trim())
          : "";

      // cover_image_url is admin-writable via RLS and isEventCoverUrl only validates the
      // path, so drop the query string and escape before it goes into email HTML.
      const coverImageHtml =
        (await isCoverImageEnabledForOrgOrFlag(eventRow.organization_id)) &&
        isEventCoverUrl(eventRow.cover_image_url)
        ? `<img src="${escapeHtml(eventRow.cover_image_url.split("?")[0])}" alt="${evName}" style="width: 100%; max-width: 600px; height: auto; border-radius: 8px; margin-bottom: 20px; display: block;" />`
        : "";

      const send = await sendGuardedEmail({
        brand: campaignBrand,
        urgent: true,
      category: "notification",
        from: inviteEmailFrom(campaignBrand),
        to: inviteeEmailLower,
        kind: "event_invite",
        idempotencyKey: cutoverOperationKey("event_invite", [invite.id]),
        operationScope: `event-invite:${invite.id}`,
        subject: `You're invited to teach: ${eventRow.name}`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
            <h2 style="color: #2563eb;">You've been invited to sign up as a teacher</h2>

            <p>Hi${invName ? ` ${invName}` : ""},</p>

            <p>${escapeHtml(user.email ?? "")} has invited you to sign up for teaching sessions:</p>

            ${coverImageHtml}

            <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
              <h3 style="margin-top: 0; color: #1f2937;">${evName}</h3>
              ${msgEsc ? `<p style="color: #4b5563; font-style: italic;">"${msgEsc}"</p>` : ""}
            </div>

            <p>Click the button below to view available teaching sessions and sign up:</p>

            <div style="text-align: center; margin: 30px 0;">
              <a href="${eventUrlWithUtm}"
                 style="background-color: #2563eb; color: white; padding: 12px 30px; text-decoration: none; border-radius: 6px; display: inline-block; font-weight: 600;">
                View Teaching Sessions
              </a>
            </div>

            <p style="color: #6b7280; font-size: 14px;">
              Or copy this link: <a href="${eventUrlWithUtm}" style="color: #2563eb;">${eventUrlWithUtm}</a>
            </p>

            <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

            <p style="color: #9ca3af; font-size: 12px;">
              This invitation was sent via ${escapeHtml(campaignBrand.name)}. If you weren't expecting this email, you can safely ignore it.
            </p>
          </div>
        `,
      });
      const settled = Boolean(send.ok || (!send.ok && (send.ambiguous || send.queued)));
      if (inviteAdmin && inviteHolder) {
        const { error: finishError } = await inviteAdmin.rpc("finish_event_invite", {
          p_id: invite.id,
          p_holder: inviteHolder,
          p_outcome: settled ? "settled" : "retryable",
        } as never);
        if (finishError) console.error("finish_event_invite failed:", finishError);
      }
      if (!send.ok) {
        // Be honest: a failed send is a failed invite. The stored row is the
        // operation. Ambiguous means the provider may already have it.
        console.error("Invite email send failed:", send.error || send.skipped);
        if (send.queued) {
          return NextResponse.json({ success: true, invite, delivery: "queued" }, { status: 202 });
        }
        if (send.ambiguous) {
          return NextResponse.json({ success: true, invite, delivery: "unconfirmed" });
        }
        return NextResponse.json(
          {
            error: "The invite could not be emailed. Please try again later.",
            retryable: Boolean(send.retryable),
            invite,
          },
          { status: send.retryable ? 503 : 502 },
        );
      }
    }

    const posthog = getPostHogClient();
    posthog.capture({
      distinctId: user.id,
      event: "invite_sent",
      properties: {
        event_id,
        has_custom_message: Boolean(message),
      },
    });

    return NextResponse.json(
      {
        success: true,
        invite,
        message: "Invite sent successfully",
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Error in POST /api/invites:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthFromRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.message }, { status: auth.status });
    }
    const { supabase, user } = auth;

    const { searchParams } = new URL(request.url);
    const event_id = searchParams.get("event_id");

    if (!event_id) {
      return NextResponse.json(
        { error: "Event ID is required" },
        { status: 400 }
      );
    }

    // Verify user owns this event
    const { data: event, error: eventError } = await supabase
      .from("campaigns")
      .select("*")
      .eq("id", event_id)
      .single();

    if (eventError || !event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }

    const eventForGet = event as Campaign;

    if (!(await userCanAdminCampaign(supabase, user, eventForGet))) {
      return NextResponse.json(
        { error: "You do not have permission to view invites for this event" },
        { status: 403 }
      );
    }

    // Fetch invites for this event
    const { data: invites, error: fetchError } = await supabase
      .from("event_invites")
      .select("*")
      .eq("campaign_id", event_id)
      .order("sent_at", { ascending: false });

    if (fetchError) {
      console.error("Error fetching invites:", fetchError);
      return NextResponse.json(
        { error: "Failed to fetch invites" },
        { status: 500 }
      );
    }

    return NextResponse.json({ invites }, { status: 200 });
  } catch (error) {
    console.error("Error in GET /api/invites:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
