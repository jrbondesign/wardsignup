import { render, screen } from "@testing-library/react";
import { isLabelTurnOnBlocked, labelsTurnOnBlocked, LABELS_LOCKED_COPY } from "@/lib/edit-slot-labels";
import EditSlotLabels from "@/components/edit/sections/EditSlotLabels";
import type { SessionData } from "@/components/edit/edit-page-shared";

const sess = (id: string, extra: Partial<SessionData> = {}): SessionData => ({
  id, day_of_week: 5, time: "17:00", end_time: "18:00", capacity: 2, location: "", notes: "", session_date: "2026-12-24", ...extra,
});
const COPY = "Labels can only be added before anyone signs up. Make a new event with labels instead.";

describe("isLabelTurnOnBlocked", () => {
  it("blocks off to on with signups", () => {
    expect(isLabelTurnOnBlocked([null, ""], [null, "Elders"], 1)).toBe(true);
  });
  it("allows off to on with no signups", () => {
    expect(isLabelTurnOnBlocked([null], ["Elders"], 0)).toBe(false);
  });
  it("allows edits when labels were already on", () => {
    expect(isLabelTurnOnBlocked(["Elders"], ["Elders", "Sisters"], 5)).toBe(false);
  });
  it("allows saves that leave labels off", () => {
    expect(isLabelTurnOnBlocked([null], ["  ", null], 5)).toBe(false);
  });
});

describe("labelsTurnOnBlocked", () => {
  it("locks only when off and signups exist", () => {
    expect(labelsTurnOnBlocked([sess("a")], 2)).toBe(true);
    expect(labelsTurnOnBlocked([sess("a")], 0)).toBe(false);
    expect(labelsTurnOnBlocked([sess("a", { label: "Elders" })], 2)).toBe(false);
  });
});

describe("EditSlotLabels lock", () => {
  const mk = (sessions: SessionData[], signupCount: number) =>
    ({ sessions, setSessions: jest.fn(), signupsBySession: {}, signupCount }) as never;
  it("shows a disabled unchecked checkbox and the copy", () => {
    expect(LABELS_LOCKED_COPY).toBe(COPY);
    render(<EditSlotLabels ctx={mk([sess("a")], 3)} eventType="spots" />);
    const box = screen.getByLabelText(/Add a label to each slot/) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(screen.getByText(COPY)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("is unchanged with no signups", () => {
    render(<EditSlotLabels ctx={mk([sess("a")], 0)} eventType="spots" />);
    expect((screen.getByLabelText(/Add a label to each slot/) as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(COPY)).toBeNull();
  });
  it("leaves existing labeled events editable", () => {
    render(<EditSlotLabels ctx={mk([sess("a", { label: "Elders" })], 3)} eventType="spots" />);
    expect((screen.getByLabelText(/Add a label to each slot/) as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(COPY)).toBeNull();
  });
});
