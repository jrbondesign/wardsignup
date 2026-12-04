import type { SessionData } from "@/components/edit/edit-page-shared";
import { cleanLabels, labelsForDate } from "@/lib/spots-session-generator";
import { INITIAL_FORM_STATE, type CreateFormState } from "@/lib/create-form-state";

export interface LabelDraft {
  on: boolean;
  mode: CreateFormState["spotsLabelMode"];
  labels: string[];
  dayLabels: Record<string, string[]>;
}

export interface LabelPlanResult {
  sessions: SessionData[];
  added: number;
  removed: number;
  /** Slots that could not be removed or relabeled because people signed up. */
  keptWithSignups: { date: string; label: string }[];
}

const key = (s: string | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Show the control only when every label on the event could have come from this
 * feature: no sections, and either no labels at all or every date and time group
 * shares one capacity that is not unlimited. Class slots (different capacities,
 * or unlimited) stay hidden, even when they have no section.
 */
export function canEditSlotLabels(sessions: SessionData[]): boolean {
  if (sessions.length === 0 || !sessions.some((s) => !!s.session_date)) return false;
  if (sessions.some((s) => (s.section ?? "").trim())) return false;
  if (!sessions.some((s) => s.label?.trim())) return true;
  const caps = new Map<string, Set<number>>();
  for (const s of sessions) {
    const k = `${s.session_date ?? "x"}|${s.time}|${s.end_time ?? ""}`;
    if (!caps.has(k)) caps.set(k, new Set());
    caps.get(k)!.add(s.capacity);
  }
  return [...caps.values()].every((c) => c.size === 1 && ![...c].some((n) => n >= 999));
}

/** Synthetic create-form state so the edit page reuses the create control as is. */
export function draftToFormState(draft: LabelDraft, sessions: SessionData[]): CreateFormState {
  const dates = Array.from(new Set(sessions.map((s) => s.session_date).filter(Boolean) as string[])).sort();
  return {
    ...INITIAL_FORM_STATE,
    eventType: "spots",
    spotsDateMode: "specific",
    spotsPickedDates: dates.map((d) => ({ id: d, date: d, start: "00:00", end: "" })),
    spotsLabelsOn: draft.on,
    spotsLabelMode: draft.mode,
    spotsLabels: draft.labels,
    spotsDayLabels: draft.dayLabels,
  };
}

/** Draft pre-filled from labels already on the event. */
export function draftFromSessions(sessions: SessionData[]): LabelDraft {
  const byDate: Record<string, string[]> = {};
  for (const s of sessions) {
    if (s.session_date && s.label?.trim()) (byDate[s.session_date] ??= []).push(s.label.trim());
  }
  const dayLabels: Record<string, string[]> = {};
  for (const [d, l] of Object.entries(byDate)) dayLabels[d] = cleanLabels(l);
  const sets = Object.values(dayLabels).map((l) => l.map(key).join("|"));
  const uniform = sets.length > 0 && new Set(sets).size === 1 && Object.keys(dayLabels).length === new Set(sessions.map((s) => s.session_date).filter(Boolean)).size;
  const labeled = Object.keys(dayLabels).length > 0;
  return {
    on: labeled,
    mode: labeled && !uniform ? "perDay" : "every",
    labels: uniform ? Object.values(dayLabels)[0] : [],
    dayLabels,
  };
}

/**
 * Pure transform of the edit page's session list. Existing sessions keep their
 * ids (and so their signups); new labeled slots are added without ids; only
 * sessions with zero signups are ever dropped.
 */
export function applyLabelDraft(
  sessions: SessionData[],
  draft: LabelDraft,
  signupsBySession: Record<string, number>,
): LabelPlanResult {
  const state = draftToFormState(draft, sessions);
  const count = (s: SessionData) => (s.id ? signupsBySession[s.id] ?? 0 : 0);

  const groups = new Map<string, SessionData[]>();
  const order: string[] = [];
  for (const s of sessions) {
    const k = s.session_date ? `${s.session_date}|${s.time}|${s.end_time ?? ""}` : `x|${order.length}`;
    if (!groups.has(k)) {
      groups.set(k, []);
      order.push(k);
    }
    groups.get(k)!.push(s);
  }

  const out: SessionData[] = [];
  let removed = 0;
  const keptWithSignups: LabelPlanResult["keptWithSignups"] = [];

  for (const k of order) {
    const group = groups.get(k)!;
    const date = group[0].session_date;
    if (!date) {
      out.push(...group);
      continue;
    }
    const want = labelsForDate(state, date);

    if (want.length === 0) {
      const anyLabeled = group.some((s) => s.label?.trim());
      if (!anyLabeled) {
        out.push(...group);
        continue;
      }
      const withSignups = group.filter((s) => count(s) > 0);
      const keep = withSignups.length > 0 ? withSignups : [group[0]];
      removed += group.length - keep.length;
      for (const s of group) {
        if (!keep.includes(s)) continue;
        if (withSignups.length > 0) {
          out.push(s);
          if (s.label?.trim()) keptWithSignups.push({ date, label: s.label.trim() });
        } else {
          out.push({ ...s, label: undefined });
        }
      }
      continue;
    }

    const used = new Set<SessionData>();
    const assigned = new Map<SessionData, string>();
    for (const label of want) {
      const match = group.find((s) => !used.has(s) && key(s.label) === key(label));
      if (match) {
        used.add(match);
        assigned.set(match, label);
      }
    }
    const taken = new Set(assigned.values());
    const openLabels = want.filter((l) => ![...taken].some((a) => key(a) === key(l)));
    const candidates = group
      .filter((s) => !used.has(s) && (!s.label?.trim() || count(s) === 0))
      .sort((a, b) => Number(!!a.label?.trim()) - Number(!!b.label?.trim()) || count(b) - count(a));
    const toCreate: string[] = [];
    for (const label of openLabels) {
      const s = candidates.shift();
      if (s) {
        used.add(s);
        assigned.set(s, label);
      } else {
        toCreate.push(label);
      }
    }
    for (const s of group) {
      const label = assigned.get(s);
      if (label !== undefined) out.push({ ...s, label });
      else if (count(s) > 0) {
        out.push(s);
        if (s.label?.trim()) keptWithSignups.push({ date, label: s.label.trim() });
      } else removed++;
    }
    const template = group[0];
    for (const label of toCreate) {
      out.push({
        day_of_week: template.day_of_week,
        time: template.time,
        end_time: template.end_time,
        capacity: template.capacity,
        location: template.location,
        notes: template.notes,
        session_date: template.session_date,
        label,
      });
    }
  }
  const added = out.filter((s) => !s.id).length;
  return { sessions: out, added, removed, keptWithSignups };
}

export const LABELS_LOCKED_COPY =
  "Labels can only be added before anyone signs up. Make a new event with labels instead.";
export const LABELS_LOCKED_ERROR = LABELS_LOCKED_COPY;

const hasLabel = (l: string | null | undefined) => !!l?.trim();

/**
 * True when a save would turn labels on (some labeled session, none labeled
 * before) for an event that already has signups.
 */
export function isLabelTurnOnBlocked(
  existingLabels: (string | null | undefined)[],
  nextLabels: (string | null | undefined)[],
  signupCount: number,
): boolean {
  if (signupCount <= 0) return false;
  if (existingLabels.some(hasLabel)) return false;
  return nextLabels.some(hasLabel);
}

/** Edit page lock: labels are off right now and the event has signups. */
export function labelsTurnOnBlocked(sessions: SessionData[], signupCount: number): boolean {
  return signupCount > 0 && !sessions.some((s) => hasLabel(s.label));
}
