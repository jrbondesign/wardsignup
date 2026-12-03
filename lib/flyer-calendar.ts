import { formatTime } from "@/lib/utils";

export interface FlyerSession {
  id: string;
  session_date: string | null;
  time: string;
  end_time: string | null;
  capacity: number;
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
  for (const list of map.values()) list.sort((a, b) => a.time.localeCompare(b.time));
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
