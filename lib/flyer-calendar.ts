import { formatTime } from "@/lib/utils";
import { compareBySortOrder } from "@/lib/session-sort-order";

export interface FlyerSession {
  id: string;
  session_date: string | null;
  time: string;
  end_time: string | null;
  capacity: number;
  label?: string | null;
  sort_order?: number | null;
  created_at?: string | null;
}

export interface FlyerSignup {
  id: string;
  session_id: string;
  member_name?: string;
  signup_note?: string | null;
  guest_names: string[];
}

export interface OrganizerSignup {
  id: string;
  session_id: string;
  member_name: string;
  signup_note: string | null;
  guest_names: string[];
}

export type MonthRef = { year: number; month: number };
export type MonthChoice = "this" | "next" | "both";

export const UNLIMITED_CAPACITY = 999;

export function isUnlimited(capacity: number): boolean {
  return capacity >= UNLIMITED_CAPACITY;
}

/** Database headcount for one signup: the registrant plus every named guest. */
export function signupHeadcount(s: { guest_names?: string[] | null }): number {
  return 1 + (s.guest_names?.length ?? 0);
}

export function sessionFilled(signups: { guest_names?: string[] | null }[]): number {
  return signups.reduce((n, s) => n + signupHeadcount(s), 0);
}

export function openSpots(capacity: number, filled: number): number {
  return Math.max(0, capacity - filled);
}

/** Only these fields ever leave the server for the organizer view. */
export function sanitizeOrganizerSignups(rows: unknown): OrganizerSignup[] {
  if (!Array.isArray(rows)) return [];
  const out: OrganizerSignup[] = [];
  for (const row of rows) {
    const r = row as Record<string, unknown>;
    if (typeof r?.id !== "string" || typeof r.session_id !== "string") continue;
    out.push({
      id: r.id,
      session_id: r.session_id,
      member_name: typeof r.member_name === "string" ? r.member_name : "",
      signup_note: typeof r.signup_note === "string" && r.signup_note ? r.signup_note : null,
      guest_names: Array.isArray(r.guest_names) ? r.guest_names.filter((g): g is string => typeof g === "string") : [],
    });
  }
  return out;
}

/** Today's calendar date (YYYY-MM-DD) in the given IANA zone. */
export function todayInZone(zone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function monthOf(dateStr: string): MonthRef {
  const [y, m] = dateStr.split("-").map(Number);
  return { year: y, month: m };
}

export function addMonths(ref: MonthRef, n: number): MonthRef {
  const idx = ref.year * 12 + (ref.month - 1) + n;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

export function monthsForChoice(choice: MonthChoice, today: string): MonthRef[] {
  const cur = monthOf(today);
  if (choice === "this") return [cur];
  if (choice === "next") return [addMonths(cur, 1)];
  return [cur, addMonths(cur, 1)];
}

export function monthKey(ref: MonthRef): string {
  return `${ref.year}-${String(ref.month).padStart(2, "0")}`;
}

export function monthLabel(ref: MonthRef): string {
  return new Date(Date.UTC(ref.year, ref.month - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export interface GridCell {
  date: string;
  day: number;
  inMonth: boolean;
}

/** Sunday to Saturday weeks covering the month. */
export function buildMonthGrid(ref: MonthRef): GridCell[][] {
  const first = new Date(Date.UTC(ref.year, ref.month - 1, 1));
  const start = new Date(first);
  start.setUTCDate(1 - first.getUTCDay());
  const daysInMonth = new Date(Date.UTC(ref.year, ref.month, 0)).getUTCDate();
  const weekCount = Math.ceil((first.getUTCDay() + daysInMonth) / 7);
  const weeks: GridCell[][] = [];
  const cursor = new Date(start);
  for (let w = 0; w < weekCount; w++) {
    const week: GridCell[] = [];
    for (let d = 0; d < 7; d++) {
      week.push({
        date: cursor.toISOString().slice(0, 10),
        day: cursor.getUTCDate(),
        inMonth: cursor.getUTCMonth() === ref.month - 1 && cursor.getUTCFullYear() === ref.year,
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    weeks.push(week);
  }
  return weeks;
}

/** Sessions with a date in the month, grouped by date, each day sorted by start time. */
export function groupSessionsByDate<T extends FlyerSession>(sessions: T[], ref: MonthRef): Map<string, T[]> {
  const key = monthKey(ref);
  const map = new Map<string, T[]>();
  for (const s of sessions) {
    if (!s.session_date || !s.session_date.startsWith(key)) continue;
    const list = map.get(s.session_date) ?? [];
    list.push(s);
    map.set(s.session_date, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.time.localeCompare(b.time) || compareBySortOrder(a, b));
  return map;
}

export function sessionsInMonth<T extends FlyerSession>(sessions: T[], ref: MonthRef): T[] {
  return sessions.filter((s) => s.session_date?.startsWith(monthKey(ref)));
}

export function timeWindowLabel(s: Pick<FlyerSession, "time" | "end_time">): string {
  return formatTime(s.time) + (s.end_time ? ` to ${formatTime(s.end_time)}` : "");
}

/** Shared window text when every session has the same start and end, else null. */
export function sharedTimeWindow(sessions: Pick<FlyerSession, "time" | "end_time">[]): string | null {
  if (sessions.length === 0) return null;
  const k = (s: Pick<FlyerSession, "time" | "end_time">) => `${s.time.slice(0, 5)}|${s.end_time?.slice(0, 5) ?? ""}`;
  const first = k(sessions[0]);
  return sessions.every((s) => k(s) === first) ? timeWindowLabel(sessions[0]) : null;
}

export function firstDescriptionLine(description: string | null | undefined): string | null {
  if (!description) return null;
  const line = description.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ?? null;
}

export function filledSummary(
  sessions: FlyerSession[],
  signupsBySession: Map<string, { guest_names?: string[] | null }[]>,
): { filled: number; total: number } | null {
  const limited = sessions.filter((s) => !isUnlimited(s.capacity));
  if (limited.length === 0) return null;
  let filled = 0;
  let total = 0;
  for (const s of limited) {
    total += s.capacity;
    filled += Math.min(sessionFilled(signupsBySession.get(s.id) ?? []), s.capacity);
  }
  return { filled, total };
}

export function publicStatusLabel(capacity: number, filled: number): string | null {
  if (isUnlimited(capacity)) return null;
  const open = openSpots(capacity, filled);
  return open === 0 ? "Full" : `${open} of ${capacity} open`;
}

export type MonthChoiceOrAuto = MonthChoice | "auto";

/** Month keys (YYYY-MM) that contain at least one dated session. */
export function monthsWithSessions(sessions: Pick<FlyerSession, "session_date">[]): string[] {
  const set = new Set<string>();
  for (const s of sessions) if (s.session_date) set.add(s.session_date.slice(0, 7));
  return [...set].sort();
}

/** The month shown by default: this month when it has sessions, else the first one after today, else the latest. */
export function defaultMonth(sessions: Pick<FlyerSession, "session_date">[], today: string): MonthRef {
  const keys = monthsWithSessions(sessions);
  const cur = monthOf(today);
  if (keys.length === 0 || keys.includes(monthKey(cur))) return cur;
  const upcoming = keys.find((k) => k > monthKey(cur));
  const pick = upcoming ?? keys[keys.length - 1];
  return monthOf(`${pick}-01`);
}

export interface MonthOption {
  id: MonthChoiceOrAuto;
  label: string;
  disabled: boolean;
}

/** Picker options. Empty months are labeled and disabled. An extra option names the default month when it is not this or next month. */
export function monthOptions(sessions: Pick<FlyerSession, "session_date">[], today: string): MonthOption[] {
  const keys = new Set(monthsWithSessions(sessions));
  const cur = monthOf(today);
  const next = addMonths(cur, 1);
  const hasCur = keys.has(monthKey(cur));
  const hasNext = keys.has(monthKey(next));
  const options: MonthOption[] = [
    { id: "this", label: hasCur ? "This month" : "This month (no sessions)", disabled: !hasCur },
    { id: "next", label: hasNext ? "Next month" : "Next month (no sessions)", disabled: !hasNext },
    { id: "both", label: hasCur || hasNext ? "This month and next" : "This month and next (no sessions)", disabled: !hasCur && !hasNext },
  ];
  const def = defaultMonth(sessions, today);
  if (!hasCur && !hasNext && keys.size > 0) options.push({ id: "auto", label: monthLabel(def), disabled: false });
  return options;
}

export function defaultChoice(sessions: Pick<FlyerSession, "session_date">[], today: string): MonthChoiceOrAuto {
  const opts = monthOptions(sessions, today);
  const cur = opts[0];
  if (!cur.disabled) return "this";
  if (!opts[1].disabled) return "next";
  return opts.find((o) => o.id === "auto") ? "auto" : "this";
}

export function monthsForOption(choice: MonthChoiceOrAuto, sessions: Pick<FlyerSession, "session_date">[], today: string): MonthRef[] {
  if (choice === "auto") return [defaultMonth(sessions, today)];
  const months = monthsForChoice(choice, today);
  if (choice !== "both") return months;
  const keys = new Set(monthsWithSessions(sessions));
  const withSessions = months.filter((m) => keys.has(monthKey(m)));
  return withSessions.length > 0 ? withSessions : months;
}

export interface CellPlanSession {
  /** Slot label shown above the time. */
  label?: string | null;
  /** Text of each signed up person line (name, +N, note). */
  people: string[];
  openLines: number;
}

export interface CellPlan {
  scale: number;
  collapseLines: boolean;
}

const SCALES = [1, 0.86, 0.74, 0.64];

/**
 * Pick a font scale (and, only if needed, collapsed write in lines) so a day cell
 * fits. Names are never dropped. Heights are in CSS px at the 7.5px base font.
 */
export function planCell(sessions: CellPlanSession[], weekCount: number): CellPlan {
  const available = weekCount >= 6 ? 96 : 118;
  const need = (scale: number, collapse: boolean) => {
    const charsPerLine = 24 / scale;
    let h = 0;
    for (const s of sessions) {
      h += 11 * scale;
      if (s.label && s.label.trim()) h += 9 * scale;
      if (s.people.length > 0) h += 9 * scale;
      for (const p of s.people) h += Math.max(1, Math.ceil(p.length / charsPerLine)) * 9.5 * scale;
      if (s.openLines > 0) h += collapse ? 9.5 * scale : s.openLines * 15 * scale;
      h += 3;
    }
    return h;
  };
  for (const scale of SCALES) if (need(scale, false) <= available) return { scale, collapseLines: false };
  const floor = SCALES[SCALES.length - 1];
  return { scale: floor, collapseLines: true };
}

/** Count text for a collapsed run of write in lines. */
export function openLinesLabel(n: number): string {
  return `+${n} open ${n === 1 ? "line" : "lines"}`;
}

/** Open or Full without numbers, for when guest counts may be hidden. */
export function coarseStatusLabel(capacity: number, filled: number): string | null {
  if (isUnlimited(capacity)) return null;
  return filled >= capacity ? "Full" : "Open";
}
