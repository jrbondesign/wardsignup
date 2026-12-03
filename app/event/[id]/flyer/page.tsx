"use client";

import { use, useEffect, useState } from "react";
import { permanentRedirect } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import QRCode from "qrcode";
import { supabase, getPublicCampaignById, getPublicDirectorySlugForCampaign } from "@/lib/supabase";
import type { Session, CampaignItemWithSignups } from "@/lib/types";
import { formatTime, nextDaySuffix, spansMultipleDays } from "@/lib/utils";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useBrand } from "@/components/BrandProvider";
import { usePublicCover } from "@/lib/use-public-cover";
import { createClientComponentClient } from "@/lib/auth";
import { resolveEffectiveEventTimezone } from "@/lib/event-timezone";
import {
  monthKey,
  defaultChoice,
  monthOptions,
  monthsForOption,
  sanitizeOrganizerSignups,
  todayInZone,
  type MonthChoiceOrAuto,
  type OrganizerSignup,
} from "@/lib/flyer-calendar";
import { FlyerMonthSheet, type FlyerView } from "@/components/flyer/FlyerMonthSheet";
import { printAfterPaint } from "@/lib/deferred-print";
import { canonicalPublicEventRedirect, cleanEventId, isPublicEventUuid, queryStringFromSearchParams } from "@/lib/public-event-id";
import { EVENT_NOT_FOUND_GUIDANCE, QR_DOWNLOAD_HINT } from "@/lib/public-event-copy";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface SessionWithSignups extends Session {
  signups: { id: string; guest_names: string[] }[] | null;
}

export default function FlyerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const brand = useBrand();
  const { id: rawId } = use(params);
  const sp = use(searchParams);
  const cleanedId = cleanEventId(rawId);
  const eventId = isPublicEventUuid(cleanedId) ? cleanedId : rawId;
  // 308 when a pasted line break is removed and the id is a real UUID. Query (UTM) stays.
  const target = canonicalPublicEventRedirect(`/event/${rawId}/flyer`, queryStringFromSearchParams(sp));
  if (target) permanentRedirect(target);
  const publicCover = usePublicCover(eventId);
  const [event, setEvent] = useState<any>(null);
  const [eventType, setEventType] = useState<"spots" | "items" | "rsvp">("spots");
  const [showCapacityPublicly, setShowCapacityPublicly] = useState(true);
  const [showSignupsPublicly, setShowSignupsPublicly] = useState(false);
  const [sessions, setSessions] = useState<SessionWithSignups[]>([]);
  const [items, setItems] = useState<CampaignItemWithSignups[]>([]);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [qrPngDataUrl, setQrPngDataUrl] = useState<string>("");
  const [signupUrl, setSignupUrl] = useState("");
  const [directorySlug, setDirectorySlug] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [monthChoice, setMonthChoice] = useState<MonthChoiceOrAuto | null>(null);
  const [view, setView] = useState<FlyerView>("public");
  const [organizerSignups, setOrganizerSignups] = useState<OrganizerSignup[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await createClientComponentClient().auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        const res = await fetch(`/api/events/${eventId}/flyer-signups`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok) return;
        const body = await res.json();
        if (!cancelled) setOrganizerSignups(sanitizeOrganizerSignups(body.signups));
      } catch {
        /* not an organizer: stay on the public view */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  useEffect(() => {
    const url = `${window.location.origin}/event/${eventId}`;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- window.location.origin is only available client-side after mount
    setSignupUrl(url);

    (async () => {
      try {
        // Visibility flags + cover/logo come from the public RPC now (SECURITY DEFINER);
        // direct table read against `campaigns` is blocked for anon by org-scoped RLS.
        const [pubResult, slugResult] = await Promise.all([
          getPublicCampaignById(eventId),
          // Directory off or RPC missing (migration not applied) → falls back to the bare host.
          getPublicDirectorySlugForCampaign(eventId),
        ]);
        const slugData = (slugResult as { data: unknown }).data;
        const slug = typeof slugData === "string" && slugData ? slugData : null;
        setDirectorySlug(slug);

        const { data: pubRows, error: eventError } = pubResult;
        const rows = Array.isArray(pubRows) ? pubRows : pubRows ? [pubRows] : [];
        const eventData = rows[0] as Record<string, any> | undefined;
        if (eventError || !eventData) throw eventError ?? new Error("Event not found");

        setEvent(eventData);

        const resolvedType: "spots" | "items" | "rsvp" =
          eventData.event_type === "items" ? "items" : eventData.event_type === "rsvp" ? "rsvp" : "spots";
        setEventType(resolvedType);
        const scp = eventData.show_capacity_publicly;
        setShowCapacityPublicly(scp == null ? true : Boolean(scp));
        setShowSignupsPublicly(eventData.show_signups_publicly === true);

        // Views have no FKs, so PostgREST cannot nest-embed them. Load parents +
        // public-safe signup views separately, then merge (never email/phone).
        if (resolvedType === "items") {
          const [{ data: itemsData }, { data: itemSignupRows }] = await Promise.all([
            supabase
              .from("campaign_items")
              .select("*")
              .eq("campaign_id", eventId)
              .order("sort_order")
              .order("created_at"),
            supabase
              .from("item_signups_public")
              .select("id, item_id, member_name, signup_note, quantity")
              .eq("campaign_id", eventId),
          ]);
          const byItemId = new Map<string, NonNullable<CampaignItemWithSignups["item_signups"]>>();
          for (const row of itemSignupRows ?? []) {
            const r = row as {
              id: string;
              item_id: string | null;
              member_name: string;
              signup_note: string | null;
              quantity: number;
            };
            if (r.item_id == null) continue;
            const list = byItemId.get(r.item_id) ?? [];
            list.push({
              id: r.id,
              member_name: r.member_name,
              signup_note: r.signup_note,
              quantity: r.quantity,
            } as never);
            byItemId.set(r.item_id, list);
          }
          setItems(
            ((itemsData || []) as CampaignItemWithSignups[]).map((item) => ({
              ...item,
              item_signups: byItemId.get(item.id) ?? [],
            }))
          );
        } else {
          const [{ data: sessionsData }, { data: signupRows }] = await Promise.all([
            supabase
              .from("sessions")
              .select(
                "id, campaign_id, day_of_week, time, end_time, session_date, capacity, location, notes, label, sort_order, created_at, updated_at"
              )
              .eq("campaign_id", eventId)
              .order("session_date", { ascending: true, nullsFirst: false })
              .order("day_of_week")
              .order("time"),
            supabase
              .from("signups_public")
              .select("id, session_id, guest_names")
              .eq("campaign_id", eventId),
          ]);
          const bySessionId = new Map<string, NonNullable<SessionWithSignups["signups"]>>();
          for (const row of signupRows ?? []) {
            const r = row as { id: string; session_id: string; guest_names: string[] | null };
            const list = bySessionId.get(r.session_id) ?? [];
            list.push({ id: r.id, guest_names: r.guest_names ?? [] });
            bySessionId.set(r.session_id, list);
          }
          setSessions(
            ((sessionsData || []) as Session[]).map((session) => ({
              ...session,
              signups: bySessionId.get(session.id) ?? [],
            })) as SessionWithSignups[]
          );
        }

        const svg = await QRCode.toString(url, {
          type: "svg",
          errorCorrectionLevel: "H",
          margin: 1,
          color: { dark: "#0D2B35", light: "#FFFFFF" },
        });
        setQrDataUrl(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);

        const png = await QRCode.toDataURL(url, {
          errorCorrectionLevel: "H",
          margin: 2,
          width: 1024,
          color: { dark: "#0D2B35", light: "#FFFFFF" },
        });
        setQrPngDataUrl(png);
      } catch (err) {
        console.error("Error fetching event for flyer:", err);
      } finally {
        setLoading(false);
      }
    })();
  }, [eventId]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F4FAFB] flex items-center justify-center">
        <LoadingSpinner size="xl" />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="min-h-screen bg-[#F4FAFB] flex items-center justify-center p-8">
        <div className="bg-white rounded-2xl shadow-[0_8px_32px_rgba(8,100,126,0.10)] p-10 max-w-md w-full text-center">
          <h1 className="font-serif text-2xl text-[#0D2B35] mb-3">Event not found</h1>
          <p className="text-sm text-[#5A8399]">This event may have been removed or the link is incorrect.</p>
          <p className="text-sm text-[#5A8399] mt-2">{EVENT_NOT_FOUND_GUIDANCE}</p>
        </div>
      </div>
    );
  }

  const displayHost = brand.siteHost.replace(/^www\./, "");
  const visitLabel = directorySlug ? `${displayHost}/w/${directorySlug}` : displayHost;
  const sessionHeadcount = (s: SessionWithSignups) => (s.signups ?? []).length;

  // Sort/filter sessions for display: keep future dates first, then fall back to day-of-week recurring
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const visibleSessions = [...sessions].sort((a, b) => {
    const ad = a.session_date ? new Date(a.session_date).getTime() : Infinity;
    const bd = b.session_date ? new Date(b.session_date).getTime() : Infinity;
    if (ad !== bd) return ad - bd;
    if (a.day_of_week !== b.day_of_week) return a.day_of_week - b.day_of_week;
    return a.time.localeCompare(b.time);
  });

  const heroEl = (
        <div className="flyer-hero">
          <div className="flyer-qr-wrap">
            {qrDataUrl && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={qrDataUrl} alt="Scan to sign up" className="flyer-qr" />
            )}
          </div>
          <div className="flyer-hero-text">
            <div className="flyer-hero-brand">
              <Image src={brand.logoSrc} alt={brand.logoAlt} width={22} height={22} className="rounded-[5px]" />
              <span>{brand.name}</span>
            </div>
            <div className="flyer-hero-label">Scan to sign up</div>
            <div className="flyer-hero-sub">
              Point your phone camera at the code. No app needed.
            </div>
            <div className="flyer-hero-or">or visit</div>
            <div className="flyer-hero-host">{visitLabel}</div>
            <div className="flyer-hero-url">{signupUrl}</div>
          </div>
        </div>
  );
  const footerEl = (
    <div className="flyer-footer flyer-cal-footer">
      <span>Made with <span style={{ color: "#e11d48" }}>♥</span> from Arizona · {displayHost}</span>
      <span>Printed {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</span>
    </div>
  );

  const allDated = sessions.length > 0 && sessions.every((s) => s.session_date);
  if (eventType === "spots" && allDated) {
    const isOrganizer = organizerSignups !== null;
    const activeView: FlyerView = isOrganizer ? view : "public";
    const today = todayInZone(resolveEffectiveEventTimezone(event.event_timezone));
    const activeChoice = monthChoice ?? defaultChoice(sessions, today);
    const months = monthsForOption(activeChoice, sessions, today);
    const flatSignups = sessions.flatMap((s) => (s.signups ?? []).map((x) => ({ ...x, session_id: s.id })));
    const choices = monthOptions(sessions, today);
    const views: { id: FlyerView; label: string }[] = isOrganizer
      ? [{ id: "organizer", label: "Organizer" }, { id: "public", label: "Public" }]
      : [];
    return (
      <div className="flyer-root min-h-screen bg-[#F4FAFB]">
        <div className="no-print bg-white border-b border-[#0E96B0]/10 sticky top-0 z-10">
          <div className="max-w-[8.5in] mx-auto px-6 py-3 flex items-center justify-between gap-3 flex-wrap">
            <Link href={`/event/${eventId}`} className="flex items-center gap-1.5 text-sm font-medium text-[#5A8399] hover:text-[#0E96B0] transition-colors no-underline">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
                <polyline points="15 18 9 12 15 6" />
              </svg>
              Back to event
            </Link>
            <div className="flex items-end gap-3 flex-wrap">
              <SegmentedControl label="Month" options={choices} value={activeChoice} onChange={setMonthChoice} />
              {views.length > 0 && <SegmentedControl label="View" options={views} value={activeView} onChange={setView} />}
              <button
                type="button"
                onClick={() => printAfterPaint()}
                className="text-sm font-semibold px-5 py-2 rounded-xl bg-gradient-to-br from-[#22C8D8] via-[#0E96B0] to-[#08647E] text-white shadow-[0_3px_10px_rgba(14,150,176,0.30)]"
              >
                Print
              </button>
            </div>
          </div>
          <div className="max-w-[8.5in] mx-auto px-6 pb-3">
            <p className="text-xs text-[#5A8399] leading-snug">
              In the print dialog, choose <strong>Save as PDF</strong> to share this sheet or keep a copy. This month and next prints as two pages.
            </p>
          </div>
        </div>
        {months.map((m) => (
          <FlyerMonthSheet
            key={monthKey(m)}
            month={m}
            view={activeView}
            sessions={sessions}
            signups={flatSignups}
            organizerSignups={organizerSignups}
            exactPublicCounts={showSignupsPublicly}
            description={event.description ?? null}
            showCapacityPublicly={showCapacityPublicly}
            header={({ contact, meta }) => (
              <>
                {heroEl}
                <div className="flyer-event-card flyer-cal-card">
                  <div className="flyer-event-card-band" />
                  <div className="flyer-event-card-inner">
                    <h1 className="flyer-title">{event.name}</h1>
                    {contact && <p className="flyer-description">{contact}</p>}
                    <p className="flyer-cal-meta">{meta}</p>
                  </div>
                </div>
              </>
            )}
            footer={footerEl}
          />
        ))}
        <style dangerouslySetInnerHTML={{ __html: PAGE_CSS + CALENDAR_CSS }} />
      </div>
    );
  }

  return (
    <div className="flyer-root min-h-screen bg-[#F4FAFB]">
      {/* Screen-only toolbar */}
      <div className="no-print bg-white border-b border-[#0E96B0]/10 sticky top-0 z-10">
        <div className="max-w-[8.5in] mx-auto px-6 py-3 flex items-center justify-between gap-3 flex-wrap">
          <Link
            href={`/event/${eventId}`}
            className="flex items-center gap-1.5 text-sm font-medium text-[#5A8399] hover:text-[#0E96B0] transition-colors no-underline"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            Back to event
          </Link>
          <div className="flex items-center gap-2">
            <div className="flex flex-col items-end gap-1 max-w-[16rem]">
              <a
                href={qrPngDataUrl}
                download={`qr-${slugify(event.name)}.png`}
                className="text-sm font-semibold px-4 py-2 rounded-xl border-[1.5px] border-[#0E96B0]/30 text-[#08647E] hover:border-[#0E96B0] hover:bg-[#E6F7FB] transition-all no-underline"
              >
                Download QR only
              </a>
              <p className="text-[11px] leading-snug text-[#5A8399] text-right m-0">{QR_DOWNLOAD_HINT}</p>
            </div>
            <button
              type="button"
              onClick={() => printAfterPaint()}
              className="text-sm font-semibold px-5 py-2 rounded-xl bg-gradient-to-br from-[#22C8D8] via-[#0E96B0] to-[#08647E] text-white shadow-[0_3px_10px_rgba(14,150,176,0.30)] hover:-translate-y-0.5 hover:shadow-[0_5px_16px_rgba(14,150,176,0.40)] transition-all"
            >
              Print / Save as PDF
            </button>
          </div>
        </div>
        <div className="max-w-[8.5in] mx-auto px-6 pb-3">
          <p className="text-xs text-[#5A8399] leading-snug">
            Tip: In the print dialog, choose <strong>Save as PDF</strong> to get a file you can email or share, or print directly to hand out in Elders Quorum, post on bulletin boards, etc.
          </p>
        </div>
      </div>

      {/* The flyer — sized to US Letter width */}
      <div className="flyer-page">
        {/* Scan-to-sign-up hero */}
        <div className="flyer-hero">
          <div className="flyer-qr-wrap">
            {qrDataUrl && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={qrDataUrl} alt="Scan to sign up" className="flyer-qr" />
            )}
          </div>
          <div className="flyer-hero-text">
            <div className="flyer-hero-brand">
              <Image src={brand.logoSrc} alt={brand.logoAlt} width={22} height={22} className="rounded-[5px]" />
              <span>{brand.name}</span>
            </div>
            <div className="flyer-hero-label">Scan to sign up</div>
            <div className="flyer-hero-sub">
              Point your phone camera at the code. No app needed.
            </div>
            <div className="flyer-hero-or">or visit</div>
            <div className="flyer-hero-host">{visitLabel}</div>
            <div className="flyer-hero-url">{signupUrl}</div>
          </div>
        </div>

        {/* Event card */}
        <div className="flyer-event-card">
          {publicCover && (
            <div className="flyer-cover-wrap">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={publicCover.url}
                alt={event.name}
                className="flyer-cover"
                style={{ objectPosition: publicCover.position }}
              />
            </div>
          )}
          <div className="flyer-event-card-band" />
          <div className="flyer-event-card-inner">
            {/* Future: Org logo support */}
            <h1 className="flyer-title">{event.name}</h1>
            {event.description && (
              <p className="flyer-description">{event.description}</p>
            )}
          </div>
        </div>

        {/* Sessions / items list */}
        {eventType === "items" && (
          <ItemsList items={items} />
        )}

        {(eventType === "spots" || eventType === "rsvp") && visibleSessions.length > 0 && (
          <SessionsList
            sessions={visibleSessions}
            showCapacityPublicly={showCapacityPublicly}
            sessionHeadcount={sessionHeadcount}
            isRsvp={eventType === "rsvp"}
            eventEndDate={eventType === "rsvp" ? (event?.event_end_date ?? null) : null}
          />
        )}

        {/* Flexible spacer — pushes footer to the bottom of the letter page */}
        <div className="flyer-spacer" />

        <div className="flyer-footer">
          Made with <span style={{ color: "#e11d48" }}>♥</span> from Arizona · {displayHost}
        </div>
      </div>

      <style dangerouslySetInnerHTML={{ __html: PAGE_CSS }} />
    </div>
  );
}

const PAGE_CSS = `
        .flyer-page {
          width: 8.5in;
          min-height: 11in;
          margin: 24px auto;
          background: white;
          box-shadow: 0 10px 40px rgba(8, 100, 126, 0.12);
          border-radius: 6px;
          overflow: hidden;
          padding: 0.55in 0.6in 0.5in;
          display: flex;
          flex-direction: column;
        }
        .flyer-spacer {
          flex: 1 1 auto;
          min-height: 0.4in;
        }
        .flyer-hero {
          display: flex;
          align-items: center;
          gap: 20px;
          padding: 16px 20px;
          background: linear-gradient(135deg, #E6F7FB 0%, #F4FAFB 100%);
          border: 1.5px solid #0D2B35;
          border-radius: 14px;
          margin-bottom: 20px;
        }
        .flyer-qr-wrap {
          width: 1.4in;
          height: 1.4in;
          padding: 6px;
          background: white;
          border-radius: 10px;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .flyer-qr {
          width: 100%;
          height: 100%;
        }
        .flyer-hero-text {
          flex: 1;
          min-width: 0;
        }
        .flyer-hero-brand {
          display: flex;
          align-items: center;
          gap: 8px;
          font-family: var(--font-dm-serif), Georgia, serif;
          font-size: 16px;
          color: #0D2B35;
          margin-bottom: 10px;
          letter-spacing: 0.3px;
        }
        .flyer-hero-label {
          font-family: var(--font-dm-serif), Georgia, serif;
          font-size: 28px;
          color: #0D2B35;
          line-height: 1.05;
          margin-bottom: 6px;
        }
        .flyer-hero-sub {
          font-size: 14px;
          color: #2E5566;
          line-height: 1.4;
          margin-bottom: 16px;
        }
        .flyer-hero-or {
          font-size: 11px;
          font-weight: 600;
          color: #5A8399;
          letter-spacing: 2px;
          text-transform: uppercase;
          margin-bottom: 4px;
        }
        .flyer-hero-host {
          font-family: var(--font-dm-serif), Georgia, serif;
          font-size: 20px;
          color: #0E96B0;
          line-height: 1.1;
          margin-bottom: 4px;
        }
        .flyer-hero-url {
          font-size: 10px;
          color: #5A8399;
          word-break: break-all;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }

        .flyer-event-card {
          border: 1px solid rgba(14, 150, 176, 0.18);
          border-radius: 16px;
          overflow: hidden;
          margin-bottom: 20px;
        }
        .flyer-cover-wrap {
          width: 100%;
          aspect-ratio: 2 / 1;
          overflow: hidden;
          background: #F4FAFB;
        }
        .flyer-cover {
          width: 100%;
          height: 100%;
          display: block;
          object-fit: cover;
        }
        .flyer-event-card-band {
          height: 6px;
          background: linear-gradient(90deg, #22C8D8, #0E96B0, #08647E);
        }
        .flyer-event-card-inner {
          padding: 20px 24px;
        }
        .flyer-organizer-logo {
          width: 48px;
          height: 48px;
          border-radius: 12px;
          border: 1px solid rgba(14, 150, 176, 0.2);
          object-fit: cover;
          margin-bottom: 10px;
        }
        .flyer-title {
          font-family: var(--font-dm-serif), Georgia, serif;
          font-size: 34px;
          line-height: 1.1;
          color: #0D2B35;
          letter-spacing: -0.3px;
          margin: 0 0 10px;
          word-wrap: break-word;
          overflow-wrap: break-word;
        }
        .flyer-description {
          font-size: 13.5px;
          line-height: 1.5;
          color: #2E5566;
          margin: 0;
          white-space: pre-wrap;
        }

        .flyer-section-header {
          font-family: var(--font-dm-serif), Georgia, serif;
          font-size: 20px;
          color: #0D2B35;
          margin: 24px 0 10px;
        }
        .flyer-session-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 8px;
        }
        .flyer-session {
          border: 1px solid rgba(14, 150, 176, 0.2);
          border-radius: 10px;
          padding: 10px 12px;
          font-size: 12.5px;
          color: #0D2B35;
          line-height: 1.35;
          background: #FAFDFE;
          break-inside: avoid;
        }
        .flyer-session-when {
          font-weight: 600;
          color: #0D2B35;
        }
        .flyer-session-meta {
          font-size: 11.5px;
          color: #5A8399;
          margin-top: 2px;
        }
        .flyer-session-capacity {
          font-size: 11px;
          font-weight: 600;
          color: #1D9E75;
          margin-top: 3px;
        }
        .flyer-session-full {
          color: #dc2626;
        }
        .flyer-session-notes {
          font-size: 11px;
          color: #5A8399;
          margin-top: 3px;
          font-style: italic;
        }

        .flyer-item {
          border: 1px solid rgba(14, 150, 176, 0.2);
          border-radius: 10px;
          padding: 10px 14px;
          margin-bottom: 6px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: #FAFDFE;
          font-size: 13px;
          color: #0D2B35;
          break-inside: avoid;
        }
        .flyer-item-label {
          font-weight: 600;
        }
        .flyer-item-meta {
          font-size: 11px;
          color: #5A8399;
        }

        .flyer-footer {
          margin-top: 14px;
          padding-top: 10px;
          border-top: 1px solid rgba(14, 150, 176, 0.15);
          font-size: 10.5px;
          color: #5A8399;
          letter-spacing: 0.3px;
          text-align: center;
        }

        @media print {
          .no-print { display: none !important; }
          html, body { background: white !important; }
          body { margin: 0; }
          .flyer-root { background: white !important; min-height: 0 !important; }
          .flyer-page {
            margin: 0 auto;
            box-shadow: none !important;
            border-radius: 0 !important;
            padding: 0.45in 0.5in !important;
          }
          @page {
            size: letter;
            margin: 0;
          }
          .flyer-session, .flyer-item, .flyer-event-card, .flyer-hero {
            break-inside: avoid;
          }
        }
      `;

const CALENDAR_CSS = `
  .flyer-cal-page { height: 11in; min-height: 11in; padding: 0.3in 0.28in 0.22in; margin: 24px auto; display: flex; flex-direction: column; break-after: page; page-break-after: always; }
  .flyer-cal-page:last-of-type { break-after: auto; page-break-after: auto; }
  .flyer-cal-page .flyer-hero { padding: 10px 14px; gap: 14px; margin-bottom: 10px; flex-shrink: 0; }
  .flyer-cal-page .flyer-qr-wrap { width: 0.9in; height: 0.9in; padding: 4px; }
  .flyer-cal-page .flyer-hero-brand { font-size: 13px; margin-bottom: 2px; }
  .flyer-cal-page .flyer-hero-label { font-size: 22px; margin-bottom: 2px; }
  .flyer-cal-page .flyer-hero-sub { font-size: 11px; margin-bottom: 4px; }
  .flyer-cal-page .flyer-hero-or { font-size: 8.5px; margin-bottom: 0; }
  .flyer-cal-page .flyer-hero-host { font-size: 16px; margin-bottom: 0; }
  .flyer-cal-page .flyer-hero-url { font-size: 8px; }
  .flyer-cal-card { margin-bottom: 8px; border-radius: 12px; flex-shrink: 0; }
  .flyer-cal-card .flyer-event-card-band { height: 4px; }
  .flyer-cal-card .flyer-event-card-inner { padding: 7px 12px 8px; }
  .flyer-cal-card .flyer-title { font-size: 22px; margin: 0; }
  .flyer-cal-card .flyer-description { font-size: 10.5px; line-height: 1.35; margin-top: 3px; white-space: normal; }
  .flyer-cal-meta { margin: 2px 0 0; font-size: 10.5px; color: #5A8399; font-weight: 500; }
  .flyer-cal { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .flyer-cal-dow { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; margin-bottom: 3px; }
  .flyer-cal-dow span { text-align: center; font-size: 9px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; color: #5A8399; }
  .flyer-cal-weeks { flex: 1 1 auto; display: grid; gap: 4px; min-height: 0; }
  .flyer-cal-week { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; min-height: 0; }
  .flyer-cal-cell { border: 1px solid rgba(14,150,176,0.18); border-radius: 6px; background: #fff; padding: 3px 4px 4px; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: visible; }
  .flyer-cal-cell.out { background: #f7fbfc; border-color: rgba(14,150,176,0.08); }
  .flyer-cal-day { font-family: var(--font-dm-serif), Georgia, serif; font-size: 12px; color: #0D2B35; line-height: 1.1; }
  .flyer-cal-cell.out .flyer-cal-day { color: #b7c9d1; }
  .flyer-cal-session + .flyer-cal-session { margin-top: 3px; }
  .flyer-cal-label { font-size: calc(8px * var(--s, 1)); font-weight: 700; color: #08647E; line-height: 1.2; margin-top: 1px; overflow-wrap: anywhere; }
  .flyer-cal-time { font-size: calc(7.5px * var(--s, 1)); font-weight: 600; color: #0D2B35; line-height: 1.2; margin: 1px 0 2px; }
  .flyer-cal-kicker { font-size: calc(6.5px * var(--s, 1)); font-weight: 650; color: #5A8399; text-transform: uppercase; letter-spacing: 0.3px; line-height: 1.2; }
  .flyer-cal-person { font-size: calc(7.5px * var(--s, 1)); line-height: 1.2; color: #2E5566; padding-top: 1px; overflow-wrap: anywhere; }
  .flyer-cal-name { font-weight: 500; }
  .flyer-cal-tag { font-size: calc(7px * var(--s, 1)); font-weight: 400; color: #5A8399; }
  .flyer-cal-line { height: calc(12px * var(--s, 1)); border-bottom: 1px solid rgba(14,150,176,0.28); margin-top: calc(3px * var(--s, 1)); flex: 0 0 auto; }
  .flyer-cal-more { font-size: calc(7px * var(--s, 1)); color: #5A8399; font-style: italic; margin-top: 2px; }
  .flyer-cal-status { margin-top: 3px; font-size: 8px; font-weight: 650; line-height: 1.2; }
  .flyer-cal-status.open { color: #1D9E75; }
  .flyer-cal-status.full { color: #dc2626; }
  .flyer-cal-footer { display: flex; justify-content: space-between; margin-top: 6px; padding-top: 5px; font-size: 9.5px; }
  .flyer-seg-label { font-size: 9.5px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; color: #5A8399; padding-left: 4px; }
  .flyer-seg { display: flex; background: #F4FAFB; border: 1.5px solid rgba(14,150,176,0.22); border-radius: 12px; padding: 3px; gap: 2px; }
  .flyer-seg button { border: 0; background: transparent; font: inherit; font-size: 12.5px; font-weight: 600; color: #2E5566; padding: 6px 11px; border-radius: 9px; white-space: nowrap; cursor: pointer; }
  .flyer-seg button:disabled { opacity: 0.45; cursor: not-allowed; }
  .flyer-seg button.is-on { background: #fff; color: #08647E; box-shadow: 0 1px 3px rgba(8,100,126,0.12); }
  @media print {
    .flyer-cal-page { margin: 0 !important; padding: 0.3in 0.28in 0.22in !important; height: 11in !important; overflow: hidden; }
  }
`;

function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string; disabled?: boolean }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="flyer-seg-label">{label}</span>
      <div className="flyer-seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={o.id} type="button" disabled={o.disabled} className={o.id === value ? "is-on" : ""} aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "event";
}

function SessionsList({
  sessions,
  showCapacityPublicly,
  sessionHeadcount,
  isRsvp,
  eventEndDate,
}: {
  sessions: SessionWithSignups[];
  showCapacityPublicly: boolean;
  sessionHeadcount: (s: SessionWithSignups) => number;
  isRsvp: boolean;
  eventEndDate: string | null;
}) {
  if (sessions.length === 0) return null;

  return (
    <div>
      <h2 className="flyer-section-header">
        {isRsvp ? "Event details" : sessions.length === 1 ? "When" : "Available sessions"}
      </h2>
      <div className={sessions.length > 1 ? "flyer-session-grid" : ""}>
        {sessions.map((s) => {
          const filled = sessionHeadcount(s);
          const isFull = filled >= s.capacity;
          const unlimited = s.capacity >= 999;
          const when = s.session_date
            ? (() => {
                const [y, m, d] = s.session_date!.split("-").map(Number);
                return new Date(y, m - 1, d).toLocaleDateString("en-US", {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                });
              })()
            : DAYS[s.day_of_week];
          const timeStr =
            formatTime(s.time) + (s.end_time ? ` to ${formatTime(s.end_time)}${nextDaySuffix(s.time, s.end_time, { multiDay: spansMultipleDays(s.session_date, eventEndDate) })}` : "");

          return (
            <div key={s.id} className="flyer-session">
              <div className="flyer-session-when">
                {when} · {timeStr}
              </div>
              {s.location && (
                <div className="flyer-session-meta">{s.location}</div>
              )}
              {s.notes && <div className="flyer-session-notes">{s.notes}</div>}
              {(!unlimited && showCapacityPublicly) && (
                <div className={`flyer-session-capacity ${isFull ? "flyer-session-full" : ""}`}>
                  {isFull ? "Full" : `${s.capacity - filled} of ${s.capacity} spots left`}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ItemsList({ items }: { items: CampaignItemWithSignups[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h2 className="flyer-section-header">Items to bring</h2>
      {items.map((item) => {
        const claimed = (item.item_signups ?? []).reduce((s, r) => s + ((r as { quantity?: number }).quantity ?? 1), 0);
        const limit = item.item_limit;
        const isFull = limit !== null && claimed >= limit;
        return (
          <div key={item.id} className="flyer-item">
            <span className="flyer-item-label">{item.label}</span>
            <span className="flyer-item-meta">
              {isFull
                ? `Full, ${claimed} claimed`
                : limit !== null
                ? `${claimed} of ${limit} claimed`
                : claimed > 0
                ? `${claimed} claimed`
                : "Open"}
            </span>
          </div>
        );
      })}
    </div>
  );
}
