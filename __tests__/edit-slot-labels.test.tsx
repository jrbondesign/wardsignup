import { render, screen, fireEvent } from "@testing-library/react";
import { applyLabelDraft, canEditSlotLabels, draftFromSessions, type LabelDraft } from "@/lib/edit-slot-labels";
import EditSlotLabels from "@/components/edit/sections/EditSlotLabels";
import type { SessionData } from "@/components/edit/edit-page-shared";

const sess = (id: string, date: string, extra: Partial<SessionData> = {}): SessionData => ({
  id, day_of_week: 5, time: "17:00", end_time: "18:00", capacity: 2, location: "", notes: "", session_date: date, ...extra,
});
const off: LabelDraft = { on: false, mode: "every", labels: [], dayLabels: {} };
const every = (...labels: string[]): LabelDraft => ({ on: true, mode: "every", labels, dayLabels: {} });
const base = [sess("a", "2026-12-24"), sess("b", "2026-12-25"), sess("c", "2026-12-26")];
const signups = { a: 3, b: 1 };

describe("applyLabelDraft", () => {
  it("keeps every existing id, gives the first label to it, adds new sessions without ids", () => {
    const r = applyLabelDraft(base, every("Elders", "Sisters"), signups);
    expect(r.sessions.filter((s) => s.id).map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(r.sessions.filter((s) => s.id).every((s) => s.label === "Elders")).toBe(true);
    const created = r.sessions.filter((s) => !s.id);
    expect(created).toHaveLength(3);
    expect(created.every((s) => s.label === "Sisters" && s.time === "17:00" && s.end_time === "18:00" && s.capacity === 2)).toBe(true);
    expect(created.map((s) => s.session_date).sort()).toEqual(["2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(r.removed).toBe(0);
  });
  it("per day labels", () => {
    const d: LabelDraft = { on: true, mode: "perDay", labels: [], dayLabels: { "2026-12-25": ["Sisters", "Elders"] } };
    const r = applyLabelDraft(base, d, signups);
    expect(r.sessions.find((s) => s.id === "b")!.label).toBe("Sisters");
    expect(r.sessions.filter((s) => s.session_date === "2026-12-25")).toHaveLength(2);
    expect(r.sessions.find((s) => s.id === "a")!.label).toBeUndefined();
  });
  it("keeps an existing label's session and adds only the missing one", () => {
    const start = [sess("a", "2026-12-24", { label: "Sisters" })];
    const r = applyLabelDraft(start, every("Elders", "Sisters"), { a: 2 });
    expect(r.sessions.find((s) => s.id === "a")!.label).toBe("Sisters");
    expect(r.sessions.filter((s) => !s.id).map((s) => s.label)).toEqual(["Elders"]);
  });
  it("never removes a session with signups when a label is dropped", () => {
    const start = [sess("a", "2026-12-24", { label: "Elders" }), sess("n", "2026-12-24", { label: "Sisters" })];
    const r = applyLabelDraft(start, every("Elders"), { a: 1, n: 4 });
    expect(r.sessions.map((s) => s.id).sort()).toEqual(["a", "n"]);
    expect(r.removed).toBe(0);
    expect(r.keptWithSignups).toEqual([{ date: "2026-12-24", label: "Sisters" }]);
  });
  it("removes only empty extra slots", () => {
    const start = [sess("a", "2026-12-24", { label: "Elders" }), sess("n", "2026-12-24", { label: "Sisters" })];
    const r = applyLabelDraft(start, every("Elders"), { a: 1 });
    expect(r.sessions.map((s) => s.id)).toEqual(["a"]);
    expect(r.removed).toBe(1);
  });
  it("turning labels off keeps the label on any slot with signups", () => {
    const start = [sess("a", "2026-12-24", { label: "Elders" }), sess("b", "2026-12-25", { label: "Elders" }), sess("c", "2026-12-25", { label: "Sisters" })];
    const r = applyLabelDraft(start, off, { a: 2, b: 1, c: 1 });
    expect(r.sessions.find((s) => s.id === "a")!.label).toBe("Elders");
    expect(r.sessions.filter((s) => s.session_date === "2026-12-25").map((s) => s.label)).toEqual(["Elders", "Sisters"]);
    expect(r.keptWithSignups).toHaveLength(3);
  });
  it("turning labels off clears the label of a slot with no signups", () => {
    const r = applyLabelDraft([sess("a", "2026-12-24", { label: "Elders" })], off, {});
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0].label).toBeUndefined();
  });
  it("never relabels a session with signups to a different label", () => {
    const start = [sess("a", "2026-12-24", { label: "Elders" })];
    const r = applyLabelDraft(start, every("Sisters"), { a: 5 });
    expect(r.sessions.find((s) => s.id === "a")!.label).toBe("Elders");
    expect(r.sessions.filter((s) => !s.id).map((s) => s.label)).toEqual(["Sisters"]);
    expect(r.keptWithSignups).toEqual([{ date: "2026-12-24", label: "Elders" }]);
  });
  it("may reuse a differently labeled session with zero signups", () => {
    const r = applyLabelDraft([sess("a", "2026-12-24", { label: "Elders" })], every("Sisters"), {});
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0]).toMatchObject({ id: "a", label: "Sisters" });
  });
  it("box off on unlabeled events changes nothing", () => {
    const r = applyLabelDraft(base, off, signups);
    expect(r.sessions).toEqual(base);
    r.sessions.forEach((s, i) => expect(s).toBe(base[i]));
    expect(draftFromSessions(base).on).toBe(false);
  });
});

describe("EditSlotLabels", () => {
  const mk = (sessions: SessionData[], setSessions = jest.fn()) =>
    ({ sessions, setSessions, signupsBySession: signups }) as never;
  it("does not touch sessions until Apply is clicked, and Apply keeps ids", () => {
    const setSessions = jest.fn();
    render(<EditSlotLabels ctx={mk(base, setSessions)} eventType="spots" />);
    expect(setSessions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Add a label to each slot/));
    fireEvent.click(screen.getByRole("button", { name: "Elders" }));
    fireEvent.click(screen.getByRole("button", { name: "Sisters" }));
    expect(screen.getByText(/People already signed up stay in the first label/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply labels to slots" }));
    const next = setSessions.mock.calls[0][0] as SessionData[];
    expect(next.filter((s) => s.id).map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(next).toHaveLength(6);
  });
  it("is hidden for class slots with no section, and nothing changes", () => {
    const setSessions = jest.fn();
    const classes = [
      sess("a", "2026-12-24", { label: "Class 1", capacity: 10 }),
      sess("b", "2026-12-24", { label: "Class 2", capacity: 999 }),
    ];
    const { container } = render(<EditSlotLabels ctx={mk(classes, setSessions)} eventType="spots" />);
    expect(container.innerHTML).toBe("");
    expect(setSessions).not.toHaveBeenCalled();
    expect(canEditSlotLabels(classes)).toBe(false);
    expect(canEditSlotLabels([sess("a", "2026-12-24", { label: "Elders" }), sess("b", "2026-12-24", { label: "Sisters" })])).toBe(true);
    expect(canEditSlotLabels([sess("a", "2026-12-24", { label: "Elders", capacity: 999 })])).toBe(false);
    expect(canEditSlotLabels(base)).toBe(true);
  });
  it("is hidden for class slot events and non spots events", () => {
    const { container, rerender } = render(<EditSlotLabels ctx={mk([sess("a", "2026-12-24", { section: "Men" })])} eventType="spots" />);
    expect(container.innerHTML).toBe("");
    rerender(<EditSlotLabels ctx={mk(base)} eventType="rsvp" />);
    expect(container.innerHTML).toBe("");
  });
});
