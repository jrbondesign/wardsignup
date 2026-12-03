import { render, screen } from "@testing-library/react";
import {
  addMonths,
  buildMonthGrid,
  filledSummary,
  firstDescriptionLine,
  groupSessionsByDate,
  monthsForChoice,
  publicStatusLabel,
  sanitizeOrganizerSignups,
  sessionFilled,
  sharedTimeWindow,
  todayInZone,
  type FlyerSession,
} from "@/lib/flyer-calendar";
import { FlyerMonthSheet } from "@/components/flyer/FlyerMonthSheet";

const s = (id: string, date: string | null, time = "17:00", end = "18:00", capacity = 2): FlyerSession => ({
  id, session_date: date, time, end_time: end, capacity,
});

describe("month grouping", () => {
  it("builds Sunday to Saturday weeks and handles December 2026", () => {
    const weeks = buildMonthGrid({ year: 2026, month: 12 });
    expect(weeks).toHaveLength(5);
    expect(weeks[0][2]).toMatchObject({ date: "2026-12-01", inMonth: true });
    expect(weeks[0][0].inMonth).toBe(false);
  });
  it("groups by date, stacks same day sessions in time order, ignores other months", () => {
    const map = groupSessionsByDate(
      [s("b", "2026-12-05", "18:00"), s("a", "2026-12-05", "12:00"), s("x", "2027-01-02"), s("n", null)],
      { year: 2026, month: 12 },
    );
    expect([...map.keys()]).toEqual(["2026-12-05"]);
    expect(map.get("2026-12-05")!.map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("resolves months relative to today in the event timezone", () => {
    expect(todayInZone("America/Phoenix", new Date("2026-12-31T23:30:00Z"))).toBe("2026-12-31");
    expect(todayInZone("Pacific/Auckland", new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
    expect(monthsForChoice("both", "2026-12-03")).toEqual([{ year: 2026, month: 12 }, { year: 2027, month: 1 }]);
    expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
  });
  it("uses the first description line only and a shared window only when identical", () => {
    expect(firstDescriptionLine("\n  Hello there \nCall 555")).toBe("Hello there");
    expect(sharedTimeWindow([s("a", "2026-12-01"), s("b", "2026-12-02")])).toMatch(/5:00.*to.*6:00/);
    expect(sharedTimeWindow([s("a", "2026-12-01"), s("b", "2026-12-02", "12:00")])).toBeNull();
  });
});

describe("headcount", () => {
  it("counts 1 plus guests", () => {
    expect(sessionFilled([{ guest_names: ["A", "B"] }, { guest_names: [] }])).toBe(4);
  });
  it("drives open labels and summary, with 999 unlimited", () => {
    expect(publicStatusLabel(2, 0)).toBe("2 of 2 open");
    expect(publicStatusLabel(2, 2)).toBe("Full");
    expect(publicStatusLabel(999, 5)).toBeNull();
    const map = new Map([["a", [{ guest_names: ["g"] }]]]);
    expect(filledSummary([s("a", "2026-12-01"), s("u", "2026-12-02", "17:00", "18:00", 999)], map)).toEqual({ filled: 2, total: 2 });
  });
});

describe("private fields", () => {
  const dirty = [{
    id: "1", session_id: "a", member_name: "Sister Lee", signup_note: "Elders", guest_names: ["G"],
    member_email: "secret@example.com", member_phone: "555-0100", cancel_token: "tok_123",
  }];
  it("sanitizer drops everything but the whitelisted fields", () => {
    const out = sanitizeOrganizerSignups(dirty);
    expect(Object.keys(out[0]).sort()).toEqual(["guest_names", "id", "member_name", "session_id", "signup_note"]);
    expect(JSON.stringify(out)).not.toMatch(/secret@|555-0100|tok_123/);
  });
  const props = (view: "public" | "organizer") => ({
    month: { year: 2026, month: 12 },
    view,
    sessions: [s("a", "2026-12-01"), s("b", "2026-12-01", "19:00")],
    signups: [{ id: "1", session_id: "a", guest_names: ["G"] }],
    organizerSignups: sanitizeOrganizerSignups(dirty),
    description: "First line\nSecond line",
    showCapacityPublicly: true,
    header: ({ contact, meta }: { contact: string | null; meta: string }) => <div>{contact}|{meta}</div>,
    footer: null,
  });
  it("public view shows counts, no names, and stacks two sessions", () => {
    const { container } = render(<FlyerMonthSheet {...props("public")} />);
    expect(screen.getAllByTestId("flyer-session")).toHaveLength(2);
    expect(screen.getByText("Full")).toBeTruthy();
    expect(screen.getByText("2 of 2 open")).toBeTruthy();
    expect(container.innerHTML).not.toMatch(/Sister Lee|secret@|555-0100|tok_123/);
    expect(container.textContent).toContain("First line|");
    expect(container.textContent).not.toContain("Second line");
  });
  it("organizer view shows typed names, +N, note tag, and write in lines by headcount", () => {
    const { container } = render(<FlyerMonthSheet {...props("organizer")} />);
    expect(container.textContent).toContain("Sister Lee");
    expect(container.textContent).toContain("+1");
    expect(container.textContent).toContain("· Elders");
    expect(screen.getAllByTestId("flyer-write-in")).toHaveLength(2);
    expect(container.innerHTML).not.toMatch(/secret@|555-0100|tok_123/);
  });
});
