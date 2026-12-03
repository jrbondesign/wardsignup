import { render, screen } from "@testing-library/react";
import {
  addMonths,
  coarseStatusLabel,
  defaultChoice,
  defaultMonth,
  monthOptions,
  monthsForOption,
  planCell,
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
    exactPublicCounts: true,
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

describe("empty months", () => {
  const dated = (...dates: string[]) => dates.map((d, i) => s(`d${i}`, d));
  it("defaults to this month when it has sessions", () => {
    expect(defaultChoice(dated("2026-12-05"), "2026-12-03")).toBe("this");
  });
  it("falls to next month when this month is empty", () => {
    expect(defaultChoice(dated("2027-01-05"), "2026-12-03")).toBe("next");
  });
  it("picks the first future month, else the latest, and offers it in the picker", () => {
    expect(defaultMonth(dated("2026-09-01", "2027-03-02", "2027-05-01"), "2026-12-03")).toEqual({ year: 2027, month: 3 });
    expect(defaultMonth(dated("2026-06-01", "2026-09-01"), "2026-12-03")).toEqual({ year: 2026, month: 9 });
    const opts = monthOptions(dated("2027-03-02"), "2026-12-03");
    expect(opts.map((o) => o.label)).toEqual([
      "This month (no sessions)", "Next month (no sessions)", "This month and next (no sessions)", "March 2027",
    ]);
    expect(opts.slice(0, 3).every((o) => o.disabled)).toBe(true);
    expect(defaultChoice(dated("2027-03-02"), "2026-12-03")).toBe("auto");
    expect(monthsForOption("auto", dated("2027-03-02"), "2026-12-03")).toEqual([{ year: 2027, month: 3 }]);
  });
  it("prints only months that have sessions for This month and next", () => {
    expect(monthsForOption("both", dated("2026-12-05"), "2026-12-03")).toEqual([{ year: 2026, month: 12 }]);
    expect(monthsForOption("both", dated("2026-12-05", "2027-01-02"), "2026-12-03")).toHaveLength(2);
  });
  it("labels and disables only the empty choice", () => {
    const opts = monthOptions(dated("2026-12-05"), "2026-12-03");
    expect(opts.map((o) => [o.label, o.disabled])).toEqual([
      ["This month", false], ["Next month (no sessions)", true], ["This month and next", false],
    ]);
  });
});

describe("public counts without guest data", () => {
  const base = {
    month: { year: 2026, month: 12 },
    sessions: [s("a", "2026-12-01"), s("b", "2026-12-02")],
    signups: [{ id: "1", session_id: "a", guest_names: [] }, { id: "2", session_id: "b", guest_names: [] }, { id: "3", session_id: "b", guest_names: [] }],
    description: null,
    showCapacityPublicly: true,
    header: ({ meta }: { meta: string }) => <div>{meta}</div>,
    footer: null,
  };
  it("shows only Open or Full and no X of Y when guest_names may be hidden", () => {
    const { container } = render(<FlyerMonthSheet {...base} view="public" organizerSignups={null} exactPublicCounts={false} />);
    expect(screen.getByText("Open")).toBeTruthy();
    expect(screen.getByText("Full")).toBeTruthy();
    expect(container.textContent).not.toMatch(/of \d+ open|spots filled/);
  });
  it("keeps numbers when show_signups_publicly is on", () => {
    const { container } = render(<FlyerMonthSheet {...base} view="public" organizerSignups={null} exactPublicCounts />);
    expect(container.textContent).toContain("1 of 2 open");
    expect(container.textContent).toContain("3 of 4 spots filled");
  });
  it("uses organizer headcounts in the Public view without rendering names", () => {
    const org = [{ id: "1", session_id: "a", member_name: "Hidden Name", signup_note: null, guest_names: ["g"] }];
    const { container } = render(<FlyerMonthSheet {...base} view="public" organizerSignups={org} exactPublicCounts={false} />);
    expect(container.textContent).toContain("Full");
    expect(container.textContent).toContain("2 of 2 open");
    expect(container.textContent).not.toContain("Hidden Name");
    expect(coarseStatusLabel(999, 1)).toBeNull();
  });
});

describe("crowded cells", () => {
  const people = (n: number) => Array.from({ length: n }, (_, i) => `Family number ${i + 1} of the ward +2 · Elders`);
  it("shrinks before collapsing and never drops a name", () => {
    expect(planCell([{ people: [], openLines: 2 }], 5)).toEqual({ scale: 1, collapseLines: false });
    const mid = planCell([{ people: people(3), openLines: 3 }], 6);
    expect(mid.scale).toBeLessThan(1);
    const crowded = planCell([{ people: people(6), openLines: 6 }], 6);
    expect(crowded.scale).toBe(0.64);
  });
  it("collapses write in lines to text only after shrinking fails, in a 6 week month", () => {
    const org = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, session_id: "a", member_name: `Family number ${i + 1} of the ward`, signup_note: "Elders", guest_names: ["x", "y"] }));
    const props = {
      month: { year: 2026, month: 8 },
      view: "organizer" as const,
      sessions: [s("a", "2026-08-31", "17:00", "18:00", 40), s("b", "2026-08-31", "19:00", "20:00", 6)],
      signups: [],
      organizerSignups: org,
      description: null,
      showCapacityPublicly: true,
      exactPublicCounts: true,
      header: () => null,
      footer: null,
    };
    expect(buildMonthGrid(props.month)).toHaveLength(6);
    const { container } = render(<FlyerMonthSheet {...props} />);
    const names = container.querySelectorAll(".flyer-cal-person");
    expect(names).toHaveLength(6);
    const cell = container.querySelector('[data-collapsed="true"]');
    expect(cell).not.toBeNull();
    expect(cell!.textContent).toMatch(/\+\d+ open lines/);
  });
  it("keeps all six write in lines for a capacity 6 slot in a 5 week month", () => {
    const props = {
      month: { year: 2026, month: 12 }, view: "organizer" as const,
      sessions: [s("a", "2026-12-01", "17:00", "18:00", 6)], signups: [], organizerSignups: [],
      description: null, showCapacityPublicly: true, exactPublicCounts: true, header: () => null, footer: null,
    };
    render(<FlyerMonthSheet {...props} />);
    expect(screen.getAllByTestId("flyer-write-in")).toHaveLength(6);
  });
});
