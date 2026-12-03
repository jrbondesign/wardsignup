import { render, screen } from "@testing-library/react";
import { generateSpotsSessions } from "@/lib/spots-session-generator";
import { INITIAL_FORM_STATE, validateForSubmit } from "@/lib/create-form-state";
import type { CreateFormState } from "@/lib/create-form-state";
import { visibleSignupNote } from "@/lib/slot-labels";
import { planCell } from "@/lib/flyer-calendar";
import { FlyerMonthSheet } from "@/components/flyer/FlyerMonthSheet";

const base = (o: Partial<CreateFormState>): CreateFormState =>
  ({ ...INITIAL_FORM_STATE, eventType: "spots", name: "Dinners", spotsCapacity: 2, ...o }) as CreateFormState;

describe("slot label generation", () => {
  const range = {
    spotsDateMode: "range" as const,
    spotsRangeStart: "2026-12-24",
    spotsRangeEnd: "2026-12-26",
    spotsStartTime: "17:00",
    spotsEndTime: "18:00",
  };
  it("makes no labels when off", () => {
    const out = generateSpotsSessions(base({ ...range, spotsLabelsOn: false, spotsLabels: ["Elders"] }));
    expect(out).toHaveLength(3);
    expect(out.every((s) => !s.label)).toBe(true);
  });
  it("every date in a date range gets one slot per label, same time and capacity", () => {
    const out = generateSpotsSessions(base({ ...range, spotsLabelsOn: true, spotsLabels: ["Sisters", "Elders", " sisters "] }));
    expect(out).toHaveLength(6);
    expect(out.filter((s) => s.session_date === "2026-12-25").map((s) => s.label)).toEqual(["Sisters", "Elders"]);
    expect(out.every((s) => s.time === "17:00" && s.end_time === "18:00" && s.capacity === 2 && s.section == null)).toBe(true);
  });
  it("works with specific dates", () => {
    const out = generateSpotsSessions(
      base({
        spotsDateMode: "specific",
        spotsPickedDates: [{ id: "a", date: "2026-12-25", start: "17:00", end: "18:00" }],
        spotsLabelsOn: true,
        spotsLabels: ["Elders", "Sisters"],
      }),
    );
    expect(out.map((s) => s.label)).toEqual(["Elders", "Sisters"]);
  });
  it("per day labels apply only to their dates; unlabeled days keep one plain slot", () => {
    const out = generateSpotsSessions(
      base({ ...range, spotsLabelsOn: true, spotsLabelMode: "perDay", spotsDayLabels: { "2026-12-25": ["Elders", "Sisters"], "2026-12-26": ["Youth"] } }),
    );
    expect(out.map((s) => [s.session_date, s.label ?? null])).toEqual([
      ["2026-12-24", null],
      ["2026-12-25", "Elders"],
      ["2026-12-25", "Sisters"],
      ["2026-12-26", "Youth"],
    ]);
  });
  it("labels each appointment slot when splitting", () => {
    const out = generateSpotsSessions(base({ ...range, spotsRangeEnd: "2026-12-24", spotsAutoSplit: true, spotsSlotDuration: 30, spotsLabelsOn: true, spotsLabels: ["Elders"] }));
    expect(out).toHaveLength(2);
    expect(out.every((s) => s.label === "Elders")).toBe(true);
  });
  it("leaves class slots (label and section) untouched", () => {
    const out = generateSpotsSessions(
      base({
        spotsDateMode: "specific",
        spotsPickedDates: [{ id: "a", date: "2026-12-25", start: "17:00", end: "18:00" }],
        spotsSlots: [{ label: "Class 1", section: "Men", capacity: 5 }],
        spotsLabelsOn: true,
        spotsLabels: ["Elders"],
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ label: "Class 1", section: "Men", capacity: 5 });
  });
  it("requires a label when labels are on", () => {
    expect(validateForSubmit(base({ ...range, spotsLabelsOn: true })).ok).toBe(false);
    expect(validateForSubmit(base({ ...range, spotsLabelsOn: true, spotsLabels: ["Elders"] })).errors).not.toContain("Add at least one slot label, or turn labels off");
  });
});

describe("note hiding", () => {
  it("hides a note equal to the label ignoring case and whitespace", () => {
    expect(visibleSignupNote("  elders ", "Elders")).toBeNull();
    expect(visibleSignupNote("Youth  Group", "youth group")).toBeNull();
    expect(visibleSignupNote("Elders", "Sisters")).toBe("Elders");
    expect(visibleSignupNote("Elders", null)).toBe("Elders");
    expect(visibleSignupNote("", "Elders")).toBeNull();
  });
});

describe("flyer labeled slots", () => {
  const sessions = [
    { id: "a", session_date: "2026-12-25", time: "17:00", end_time: "18:00", capacity: 2, label: "Sisters" },
    { id: "b", session_date: "2026-12-25", time: "17:00", end_time: "18:00", capacity: 2, label: "Elders" },
  ];
  const org = [
    { id: "1", session_id: "b", member_name: "Brittany Kinnard", signup_note: " elders", guest_names: [] },
    { id: "2", session_id: "a", member_name: "Ann Lee", signup_note: "Elders", guest_names: [] },
  ];
  it("stacks labels above times, hides repeated notes, keeps other notes", () => {
    const { container } = render(
      <FlyerMonthSheet
        month={{ year: 2026, month: 12 }} view="organizer" sessions={sessions} signups={[]} organizerSignups={org}
        description={null} showCapacityPublicly exactPublicCounts header={() => null} footer={null}
      />,
    );
    const labels = screen.getAllByTestId("flyer-slot-label").map((n) => n.textContent);
    expect(labels).toEqual(["Sisters", "Elders"]);
    const cell = screen.getAllByTestId("flyer-slot-label")[0].closest(".flyer-cal-cell")!;
    expect(cell.querySelectorAll("[data-testid=flyer-session]")).toHaveLength(2);
    const first = cell.querySelector("[data-testid=flyer-session]")!;
    expect(first.firstElementChild!.getAttribute("data-testid")).toBe("flyer-slot-label");
    expect(container.textContent).toContain("Brittany Kinnard");
    expect(container.textContent).not.toContain("Brittany Kinnard · ");
    expect(container.textContent).toContain("Ann Lee · Elders");
  });
  it("shrinks crowded labeled cells", () => {
    const one = (label: string | null) => ({ label, people: ["A", "B"], openLines: 2 });
    expect(planCell([one("Elders"), one("Sisters")], 5).scale).toBeLessThan(1);
    expect(planCell([one("Elders")], 5).scale).toBe(1);
  });
});

import { labelsOnButNoneApply } from "@/lib/spots-session-generator";
import { groupSessionsByDate } from "@/lib/flyer-calendar";

describe("follow ups", () => {
  const range = { spotsDateMode: "range" as const, spotsRangeStart: "2026-12-24", spotsRangeEnd: "2026-12-26", spotsStartTime: "17:00" };
  it("flags labels on with none applying", () => {
    expect(labelsOnButNoneApply(base({ ...range, spotsLabelsOn: true }))).toBe(true);
    expect(labelsOnButNoneApply(base({ ...range, spotsLabelsOn: true, spotsLabels: ["  "] }))).toBe(true);
    expect(labelsOnButNoneApply(base({ ...range, spotsLabelsOn: true, spotsLabelMode: "perDay", spotsDayLabels: { "2026-12-25": [] } }))).toBe(true);
    expect(labelsOnButNoneApply(base({ ...range, spotsLabelsOn: true, spotsLabelMode: "perDay", spotsDayLabels: { "2026-12-25": ["Elders"] } }))).toBe(false);
    expect(labelsOnButNoneApply(base({ ...range, spotsLabelsOn: true, spotsLabels: ["Elders"] }))).toBe(false);
    expect(labelsOnButNoneApply(base({ ...range, spotsLabelsOn: false }))).toBe(false);
  });
  it("flyer breaks same time ties by sort_order", () => {
    const mk = (id: string, time: string, sort_order: number | null) => ({ id, session_date: "2026-12-25", time, end_time: null, capacity: 2, sort_order });
    const m = groupSessionsByDate([mk("c", "17:00", 2), mk("a", "17:00", 1), mk("early", "09:00", 9)], { year: 2026, month: 12 });
    expect(m.get("2026-12-25")!.map((s) => s.id)).toEqual(["early", "a", "c"]);
  });
});
