import {
  buildMonthGrid,
  filledSummary,
  firstDescriptionLine,
  groupSessionsByDate,
  isUnlimited,
  monthLabel,
  openSpots,
  publicStatusLabel,
  sessionFilled,
  sessionsInMonth,
  sharedTimeWindow,
  timeWindowLabel,
  type FlyerSession,
  type FlyerSignup,
  type MonthRef,
  type OrganizerSignup,
} from "@/lib/flyer-calendar";

export type FlyerView = "public" | "organizer";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const UNLIMITED_WRITE_IN_LINES = 2;

export function FlyerMonthSheet({
  month,
  view,
  sessions,
  signups,
  organizerSignups,
  description,
  showCapacityPublicly,
  header,
  footer,
}: {
  month: MonthRef;
  view: FlyerView;
  sessions: FlyerSession[];
  signups: FlyerSignup[];
  organizerSignups: OrganizerSignup[];
  description: string | null;
  showCapacityPublicly: boolean;
  header: (info: { contact: string | null; meta: string }) => React.ReactNode;
  footer: React.ReactNode;
}) {
  const isOrganizer = view === "organizer";
  const countSource: { session_id: string; guest_names?: string[] | null }[] = isOrganizer ? organizerSignups : signups;
  const bySession = new Map<string, { session_id: string; guest_names?: string[] | null }[]>();
  for (const s of countSource) {
    const list = bySession.get(s.session_id) ?? [];
    list.push(s);
    bySession.set(s.session_id, list);
  }
  const namesBySession = new Map<string, OrganizerSignup[]>();
  if (isOrganizer) {
    for (const s of organizerSignups) {
      const list = namesBySession.get(s.session_id) ?? [];
      list.push(s);
      namesBySession.set(s.session_id, list);
    }
  }

  const monthSessions = sessionsInMonth(sessions, month);
  const byDate = groupSessionsByDate(sessions, month);
  const weeks = buildMonthGrid(month);
  const shared = sharedTimeWindow(monthSessions);
  const onePerDay = [...byDate.values()].every((l) => l.length === 1);
  const summary = isOrganizer || showCapacityPublicly ? filledSummary(monthSessions, bySession) : null;
  const contact = firstDescriptionLine(description);

  const meta = [
    monthLabel(month),
    shared ? `${shared}${onePerDay ? " each day" : ""}` : null,
    summary ? `${summary.filled} of ${summary.total} spots filled` : null,
  ].filter(Boolean);

  return (
    <section className="flyer-page flyer-cal-page" data-flyer-view={view} data-testid="flyer-month">
      {header({ contact, meta: meta.join(" · ") })}
      <div className="flyer-cal">
        <div className="flyer-cal-dow">
          {DOW.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div className="flyer-cal-weeks" style={{ gridTemplateRows: `repeat(${weeks.length}, 1fr)` }}>
          {weeks.map((week) => (
            <div key={week[0].date} className="flyer-cal-week">
              {week.map((cell) => {
                const daySessions = cell.inMonth ? byDate.get(cell.date) ?? [] : [];
                return (
                  <div key={cell.date} className={`flyer-cal-cell${cell.inMonth ? "" : " out"}`}>
                    <div className="flyer-cal-day">{cell.day}</div>
                    {daySessions.map((s) => {
                      const filled = sessionFilled(bySession.get(s.id) ?? []);
                      const people = namesBySession.get(s.id) ?? [];
                      const open = openSpots(s.capacity, filled);
                      const lines = isUnlimited(s.capacity) ? UNLIMITED_WRITE_IN_LINES : open;
                      const status = publicStatusLabel(s.capacity, filled);
                      return (
                        <div key={s.id} className="flyer-cal-session" data-testid="flyer-session">
                          <div className="flyer-cal-time">{timeWindowLabel(s)}</div>
                          {isOrganizer ? (
                            <>
                              {people.length > 0 && <div className="flyer-cal-kicker">Signed up</div>}
                              {people.map((p) => (
                                <div key={p.id} className="flyer-cal-person">
                                  <span className="flyer-cal-name">{p.member_name}</span>
                                  {p.guest_names.length > 0 && <span className="flyer-cal-tag"> +{p.guest_names.length}</span>}
                                  {p.signup_note && <span className="flyer-cal-tag"> · {p.signup_note}</span>}
                                </div>
                              ))}
                              {Array.from({ length: lines }, (_, i) => (
                                <div key={i} className="flyer-cal-line" data-testid="flyer-write-in" />
                              ))}
                            </>
                          ) : (
                            showCapacityPublicly && status && (
                              <div className={`flyer-cal-status ${status === "Full" ? "full" : "open"}`}>{status}</div>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      {footer}
    </section>
  );
}
