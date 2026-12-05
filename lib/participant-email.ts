import { escapeHtml } from "@/lib/html-escape";
import {
  participantEmailFrom,
  publicSiteOriginAndBrandForCampaign,
  type PublicBrand,
} from "@/lib/brand";
import { buildParticipantEmailFooterHtml } from "@/lib/site-footer";
import { formatSessionSlotLabel } from "@/lib/organizer-email";
import { hasEmailProviderConfigured } from "@/lib/email-deliver";
import { sendGuardedEmail } from "@/lib/email-send";
import { cutoverOperationKey } from "@/lib/email-operation-key";
import type { Campaign } from "@/lib/types";
import { withUtm } from "@/lib/utm";
import { googleTemplateDates, rsvpEventEndDate } from "@/lib/calendar-times";

function runYourOwnCtaHtml(siteOrigin: string): string {
  const createPageUrl = withUtm(`${siteOrigin}/create`, {
    utm_source: "signup_confirmation",
    utm_medium: "email",
    utm_campaign: "run_your_own",
  });
  return `
    <div style="margin:20px 0 0;padding:16px 0 0;border-top:1px solid rgba(14,150,176,0.12);">
      <p style="margin:0;font-size:13px;color:#5A8399;">
        <a href="${escapeHtml(createPageUrl)}" style="color:#0E96B0;font-weight:600;text-decoration:none;">Run your own ward signup, free</a>
      </p>
    </div>
  `;
}

type SessionFields = {
  day_of_week: number;
  time: string;
  end_time: string | null;
  session_date: string | null;
};

export type ParticipantCampaignEmailFields = Pick<
  Campaign,
  "id" | "name" | "brand_id" | "public_host" | "event_timezone" | "event_end_date" | "event_type"
>;

function eventLink(siteOrigin: string, campaignId: string): string {
  const base = siteOrigin.replace(/\/$/, "");
  return withUtm(`${base}/event/${campaignId}`, {
    utm_source: "participant_email",
    utm_medium: "email",
    utm_campaign: "confirmation",
  });
}

type ParticipantEmailCampaign = "confirmation" | "batch_confirmation" | "reminder";

/**
 * Tag a participant's cancel / manage link with the same UTM params as that
 * email's event link (PR #69 convention). Token links keep working: the token
 * is in the path, and withUtm keeps existing params and hashes.
 */
export function participantManageLink(url: string, campaign: ParticipantEmailCampaign): string {
  return withUtm(url, { utm_source: "participant_email", utm_medium: "email", utm_campaign: campaign });
}

function participantFooter(brand: PublicBrand): string {
  return buildParticipantEmailFooterHtml(brand);
}

function buildGoogleCalendarUrl(
  session: SessionFields,
  campaignName: string,
  eventUrl: string,
  timezone: string | null | undefined,
  eventEndDate?: string | null,
): string | null {
  if (!session.session_date || !session.time) return null;
  // End earlier than start ends the next day; multi-day same-day ranges repeat daily.
  const g = googleTemplateDates({
    date: session.session_date,
    start: session.time,
    end: session.end_time,
    eventEndDate,
  });
  if (!g) return null;
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: campaignName,
    dates: g.dates,
    details: `Sign up or manage your spot: ${eventUrl}`,
    ...(timezone ? { ctz: timezone } : {}),
  });
  if (g.recur) params.set("recur", g.recur);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export async function sendParticipantSignupConfirmation(params: {
  to: string;
  memberName: string;
  campaign: ParticipantCampaignEmailFields;
  session: SessionFields;
  cancelUrl?: string;
  cancelToken?: string;
  guestNames?: string[];
  /** Signup row id. Required for a stable cutover key. Omitted on the live path. */
  operationId?: string;
}): Promise<{ ok: true } | { ok: false; error: string; retryable?: boolean; queued?: boolean; ambiguous?: boolean; terminal?: boolean }> {
  const { siteOrigin, brand } = publicSiteOriginAndBrandForCampaign(params.campaign);
  if (!hasEmailProviderConfigured(brand)) {
    return { ok: false, error: "Resend not configured for brand" };
  }

  const slotLabel = formatSessionSlotLabel(params.session, {
    eventTimezone: params.campaign.event_timezone,
    eventEndDate: rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date),
    eventType: params.campaign.event_type ?? null,
  });
  const eventTitle = escapeHtml(params.campaign.name);
  const name = escapeHtml(params.memberName.trim());
  const link = eventLink(siteOrigin, params.campaign.id);
  const cancelLink = params.cancelUrl
    ? `&nbsp;·&nbsp;<a href="${escapeHtml(participantManageLink(params.cancelUrl, "confirmation"))}" style="color:#5A8399;">Cancel my signup</a>`
    : "";

  const guests = params.guestNames?.filter(Boolean) ?? [];
  const guestLine = guests.length > 0
    ? `<p style="margin:0 0 8px;font-size:15px;"><strong>Attending with you:</strong> ${escapeHtml(guests.join(", "))}</p>`
    : "";

  // Calendar links — only when there's a specific date
  const googleCalUrl = buildGoogleCalendarUrl(
    params.session,
    params.campaign.name,
    link,
    params.campaign.event_timezone,
    rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date),
  );
  const successPageUrl = params.cancelToken
    ? participantManageLink(`${siteOrigin}/signup-success/${params.cancelToken}`, "confirmation")
    : null;
  const calendarBlock = googleCalUrl
    ? `
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0;">
      <tr>
        <td style="padding-bottom:8px;font-size:12px;font-weight:600;color:#5A8399;text-transform:uppercase;letter-spacing:0.5px;">Add to calendar</td>
      </tr>
      <tr>
        <td>
          <a href="${escapeHtml(googleCalUrl)}" style="display:inline-block;margin-right:8px;padding:8px 16px;border-radius:8px;border:1.5px solid rgba(14,150,176,0.30);font-size:13px;font-weight:600;color:#0E96B0;text-decoration:none;">Google Calendar</a>${successPageUrl ? `<a href="${escapeHtml(successPageUrl)}" style="display:inline-block;padding:8px 16px;border-radius:8px;border:1.5px solid rgba(14,150,176,0.30);font-size:13px;font-weight:600;color:#0E96B0;text-decoration:none;">Apple / Outlook (.ics)</a>` : ""}
        </td>
      </tr>
    </table>`
    : "";

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;line-height:1.5;color:#0D2B35;max-width:560px;width:100%;box-sizing:border-box;padding:0 4px;word-wrap:break-word;">
    <p style="margin:0 0 12px;font-size:16px;">Hi ${name},</p>
    <p style="margin:0 0 12px;font-size:15px;">You&apos;re signed up for <strong>${eventTitle}</strong>.</p>
    <p style="margin:0 0 8px;font-size:15px;"><strong>When:</strong> ${escapeHtml(slotLabel)}</p>
    ${params.session.session_date ? `<p style="margin:0 0 12px;font-size:13px;color:#5A8399;">We&apos;ll send you a reminder the day before.</p>` : ""}
    ${guestLine}
    ${calendarBlock}
    <p style="margin:20px 0 0;font-size:14px;">
      <a href="${escapeHtml(link)}" style="color:#0E96B0;font-weight:600;">View event</a>${cancelLink}
    </p>
    ${runYourOwnCtaHtml(siteOrigin)}
    ${participantFooter(brand)}
  </div>`;

  const from = participantEmailFrom(brand);
  const send = await sendGuardedEmail({
    brand,
    urgent: true,
      category: "transactional",
    kind: "signup_confirmation",
    from,
    to: params.to.trim(),
    subject: `You’re signed up: ${params.campaign.name}`,
    html,
    idempotencyKey: cutoverOperationKey("signup_confirmation", [params.operationId]),
  });

  if (!send.ok) {
    return {
      ok: false,
      error: send.error || send.skipped || "send failed",
      retryable: Boolean(send.retryable),
      queued: Boolean(send.queued),
      ambiguous: Boolean(send.ambiguous),
      terminal: Boolean(send.terminal) || send.skipped === "suppressed",
    };
  }
  return { ok: true };
}

export async function sendParticipantReminderEmail(params: {
  to: string;
  memberName: string;
  campaign: ParticipantCampaignEmailFields;
  session: SessionFields;
  cancelUrl?: string;
  cancelToken?: string;
  /** Signup row id. Required for a stable cutover key. */
  signupId?: string;
}): Promise<{ ok: true } | { ok: false; error: string; retryable?: boolean; queued?: boolean; ambiguous?: boolean; terminal?: boolean }> {
  const { siteOrigin, brand } = publicSiteOriginAndBrandForCampaign(params.campaign);
  if (!hasEmailProviderConfigured(brand)) {
    return { ok: false, error: "Resend not configured for brand" };
  }

  const slotLabel = formatSessionSlotLabel(params.session, {
    eventTimezone: params.campaign.event_timezone,
    eventEndDate: rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date),
    eventType: params.campaign.event_type ?? null,
  });
  const eventTitle = escapeHtml(params.campaign.name);
  const name = escapeHtml(params.memberName.trim());
  const link = withUtm(
    `${siteOrigin.replace(/\/$/, "")}/event/${params.campaign.id}`,
    {
      utm_source: "participant_email",
      utm_medium: "email",
      utm_campaign: "reminder",
    }
  );
  const cancelLink = params.cancelUrl
    ? `&nbsp;·&nbsp;<a href="${escapeHtml(participantManageLink(params.cancelUrl, "reminder"))}" style="color:#5A8399;">Cancel my signup</a>`
    : "";

  // Calendar links
  const googleCalUrl = buildGoogleCalendarUrl(
    params.session,
    params.campaign.name,
    link,
    params.campaign.event_timezone,
    rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date),
  );
  const successPageUrl = params.cancelToken
    ? participantManageLink(`${siteOrigin}/signup-success/${params.cancelToken}`, "reminder")
    : null;
  const calendarBlock = googleCalUrl
    ? `
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0;">
      <tr>
        <td style="padding-bottom:8px;font-size:12px;font-weight:600;color:#5A8399;text-transform:uppercase;letter-spacing:0.5px;">Add to calendar</td>
      </tr>
      <tr>
        <td>
          <a href="${escapeHtml(googleCalUrl)}" style="display:inline-block;margin-right:8px;padding:8px 16px;border-radius:8px;border:1.5px solid rgba(14,150,176,0.30);font-size:13px;font-weight:600;color:#0E96B0;text-decoration:none;">Google Calendar</a>${successPageUrl ? `<a href="${escapeHtml(successPageUrl)}" style="display:inline-block;padding:8px 16px;border-radius:8px;border:1.5px solid rgba(14,150,176,0.30);font-size:13px;font-weight:600;color:#0E96B0;text-decoration:none;">Apple / Outlook (.ics)</a>` : ""}
        </td>
      </tr>
    </table>`
    : "";

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;line-height:1.5;color:#0D2B35;max-width:560px;width:100%;box-sizing:border-box;padding:0 4px;word-wrap:break-word;">
    <p style="margin:0 0 12px;font-size:16px;">Hi ${name},</p>
    <p style="margin:0 0 12px;font-size:15px;">You signed up for <strong>${eventTitle}</strong> and it&apos;s coming up in about 24 hours.</p>
    <p style="margin:0 0 8px;font-size:15px;"><strong>When:</strong> ${escapeHtml(slotLabel)}</p>
    ${calendarBlock}
    <p style="margin:20px 0 0;font-size:14px;">
      <a href="${escapeHtml(link)}" style="color:#0E96B0;font-weight:600;">View event</a>${cancelLink}
    </p>
    ${participantFooter(brand)}
  </div>`;

  const from = participantEmailFrom(brand);
  const send = await sendGuardedEmail({
    brand,
    urgent: true,
      category: "notification",
    // Bulk kind: Brevo first when configured (lib/email-deliver.ts BULK_KINDS).
    kind: "reminder",
    from,
    to: params.to.trim(),
    subject: `Reminder tomorrow: ${params.campaign.name}`,
    html,
    idempotencyKey: cutoverOperationKey("reminder", [params.signupId]),
  });

  if (!send.ok) {
    return {
      ok: false,
      error: send.error || send.skipped || "send failed",
      retryable: Boolean(send.retryable),
      queued: Boolean(send.queued),
      ambiguous: Boolean(send.ambiguous),
      terminal: Boolean(send.terminal) || send.skipped === "suppressed",
    };
  }
  return { ok: true };
}

export async function sendParticipantBatchSignupConfirmation(params: {
  to: string;
  memberName: string;
  campaign: ParticipantCampaignEmailFields;
  sessions: SessionFields[];
  cancelUrl?: string;
  cancelToken?: string;
  /** Per-slot cancel URLs, aligned with `sessions`. Each signup row has its own
   * cancel token, so a single `cancelUrl` can only ever cancel one slot. */
  sessionCancelUrls?: (string | null)[];
  guestNames?: string[];
  /** Stable id for the whole batch, such as the sorted signup ids. */
  operationId?: string;
}): Promise<{ ok: true } | { ok: false; error: string; retryable?: boolean; queued?: boolean; ambiguous?: boolean; terminal?: boolean }> {
  if (params.sessions.length === 0) {
    return { ok: false, error: "No sessions to confirm" };
  }

  // Single-slot batch: reuse the existing single-slot template verbatim so the
  // email looks identical to the pre-bulk-endpoint behavior for that case.
  if (params.sessions.length === 1) {
    return sendParticipantSignupConfirmation({
      to: params.to,
      memberName: params.memberName,
      campaign: params.campaign,
      session: params.sessions[0],
      cancelUrl: params.cancelUrl,
      cancelToken: params.cancelToken,
      guestNames: params.guestNames,
      operationId: params.operationId,
    });
  }

  const { siteOrigin, brand } = publicSiteOriginAndBrandForCampaign(params.campaign);
  if (!hasEmailProviderConfigured(brand)) {
    return { ok: false, error: "Resend not configured for brand" };
  }

  const eventTitle = escapeHtml(params.campaign.name);
  const name = escapeHtml(params.memberName.trim());
  const link = withUtm(
    `${siteOrigin.replace(/\/$/, "")}/event/${params.campaign.id}`,
    {
      utm_source: "participant_email",
      utm_medium: "email",
      utm_campaign: "batch_confirmation",
    }
  );
  const cancelLink = params.cancelUrl
    ? `&nbsp;·&nbsp;<a href="${escapeHtml(participantManageLink(params.cancelUrl, "batch_confirmation"))}" style="color:#5A8399;">Manage my signups</a>`
    : "";

  const guests = params.guestNames?.filter(Boolean) ?? [];
  const guestLine = guests.length > 0
    ? `<p style="margin:0 0 8px;font-size:15px;"><strong>Attending with you:</strong> ${escapeHtml(guests.join(", "))}</p>`
    : "";

  const slotItems = params.sessions
    .map((s, i) => {
      const slotCancelUrl = params.sessionCancelUrls?.[i];
      const slotCancel = slotCancelUrl
        ? `&nbsp;·&nbsp;<a href="${escapeHtml(participantManageLink(slotCancelUrl, "batch_confirmation"))}" style="color:#5A8399;font-size:13px;">Cancel</a>`
        : "";
      return `<li style="margin:0 0 4px;font-size:15px;">${escapeHtml(
        formatSessionSlotLabel(s, { eventTimezone: params.campaign.event_timezone, eventEndDate: rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date) }),
      )}${slotCancel}</li>`;
    })
    .join("");

  // One calendar link per session — slot times/dates can differ across the batch
  // so we don't merge into a recurrence here.
  const calendarLinks = params.sessions
    .map((s) =>
      buildGoogleCalendarUrl(
        s,
        params.campaign.name,
        link,
        params.campaign.event_timezone,
        rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date),
      ),
    )
    .filter((u): u is string => Boolean(u));

  // Single Apple/Outlook download covers every slot in one click — the .ics
  // endpoint returns one VEVENT per slot. Google's "Add to Calendar" URL only
  // supports a single event, so we still emit one Google button per slot.
  const icsAllUrl = params.cancelToken
    ? `${siteOrigin}/api/signups/calendar/${params.cancelToken}`
    : null;

  const calendarButtons = calendarLinks
    .map((url, i) => {
      const label = formatSessionSlotLabel(params.sessions[i], {
        eventTimezone: params.campaign.event_timezone,
        eventEndDate: rsvpEventEndDate(params.campaign.event_type, params.campaign.event_end_date),
    eventType: params.campaign.event_type ?? null,
      });
      return `<a href="${escapeHtml(url)}" style="display:inline-block;margin:0 8px 8px 0;padding:8px 16px;border-radius:8px;border:1.5px solid rgba(14,150,176,0.30);font-size:13px;font-weight:600;color:#0E96B0;text-decoration:none;">Google: ${escapeHtml(label)}</a>`;
    })
    .join("");

  const calendarBlock = calendarLinks.length > 0
    ? `
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0;">
      <tr>
        <td style="padding-bottom:8px;font-size:12px;font-weight:600;color:#5A8399;text-transform:uppercase;letter-spacing:0.5px;">Add to calendar</td>
      </tr>
      <tr>
        <td>
          ${icsAllUrl ? `<a href="${escapeHtml(icsAllUrl)}" style="display:inline-block;margin:0 8px 8px 0;padding:8px 16px;border-radius:8px;border:1.5px solid rgba(14,150,176,0.30);font-size:13px;font-weight:600;color:#0E96B0;text-decoration:none;">Apple / Outlook (.ics), all ${params.sessions.length} slots</a>` : ""}
          ${calendarButtons}
        </td>
      </tr>
    </table>`
    : "";

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;line-height:1.5;color:#0D2B35;max-width:560px;width:100%;box-sizing:border-box;padding:0 4px;word-wrap:break-word;">
    <p style="margin:0 0 12px;font-size:16px;">Hi ${name},</p>
    <p style="margin:0 0 12px;font-size:15px;">You&apos;re signed up for <strong>${eventTitle}</strong> for the following slots:</p>
    <ul style="margin:0 0 12px 18px;padding:0;">${slotItems}</ul>
    <p style="margin:0 0 12px;font-size:13px;color:#5A8399;">We&apos;ll send you a reminder the day before each one.</p>
    ${guestLine}
    ${calendarBlock}
    <p style="margin:20px 0 0;font-size:14px;">
      <a href="${escapeHtml(link)}" style="color:#0E96B0;font-weight:600;">View event</a>${cancelLink}
    </p>
    ${runYourOwnCtaHtml(siteOrigin)}
    ${participantFooter(brand)}
  </div>`;

  const from = participantEmailFrom(brand);
  const send = await sendGuardedEmail({
    brand,
    urgent: true,
      category: "transactional",
    kind: "signup_confirmation",
    from,
    to: params.to.trim(),
    subject: `You’re signed up: ${params.campaign.name} (${params.sessions.length} slots)`,
    html,
    idempotencyKey: cutoverOperationKey("signup_confirmation", [params.operationId]),
  });

  if (!send.ok) {
    return {
      ok: false,
      error: send.error || send.skipped || "send failed",
      retryable: Boolean(send.retryable),
      queued: Boolean(send.queued),
      ambiguous: Boolean(send.ambiguous),
      terminal: Boolean(send.terminal) || send.skipped === "suppressed",
    };
  }
  return { ok: true };
}
