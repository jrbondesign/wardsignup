import {
  EVENT_TEMPLATES,
  getEventTemplate,
  getTemplatesForBrand,
  TEMPLATES_INITIAL_VISIBLE,
} from "@/lib/event-template-data";
import { applyPreset, buildPreset } from "@/lib/event-presets";
import { INITIAL_FORM_STATE } from "@/lib/create-form-state";
import { generateSpotsSessions } from "@/lib/spots-session-generator";
import { safeReturnPath } from "@/lib/auth-return-path";

const DASHES = /[-\u2010-\u2015]/;
const ORIGINAL_KEYS = [
  "tithing-declaration",
  "missionary-dinners",
  "ward-potluck",
  "cleaning-crew",
  "interviews",
  "ward-christmas-party",
  "giving-machine",
  "service-project",
  "moving-help",
  "fathers-sons",
  "service-day",
  "fireside",
  "temple-trip",
] as const;

const NEW_KEYS = ["cannery-assignment", "temple-cleaning", "meals-for-a-family"] as const;

function userFacingCopy(...values: Array<string | undefined>) {
  return values.filter((v): v is string => Boolean(v)).join("\n");
}

describe("Cannery, Temple Cleaning, and Meals for a family templates", () => {
  it("appends the three new templates after the original 13 and leaves the first 13 unchanged", () => {
    expect(EVENT_TEMPLATES).toHaveLength(16);
    expect(EVENT_TEMPLATES.slice(0, 13).map((t) => t.key)).toEqual([...ORIGINAL_KEYS]);
    expect(EVENT_TEMPLATES.slice(13).map((t) => t.key)).toEqual([...NEW_KEYS]);
    expect(TEMPLATES_INITIAL_VISIBLE).toBe(6);
    expect(getTemplatesForBrand("wardsignup").map((t) => t.key)).toEqual(
      EVENT_TEMPLATES.map((t) => t.key),
    );
  });

  it("prefills Cannery Assignment as Saturday 8:00 AM to 12:00 PM with capacity 6", () => {
    const t = getEventTemplate("cannery-assignment")!;
    expect(t).toBeDefined();
    expect(t.label).toBe("Cannery Assignment");
    expect(t.defaultName).toBe("Cannery Assignment");
    expect(t.catId).toBe("sessions");
    expect(t.allowGuestsDefault).toBe(false);
    expect(t.brands).toEqual(["wardsignup"]);

    const { patch } = buildPreset("cannery-assignment");
    expect(patch.eventType).toBe("spots");
    expect(patch.allowGuests).toBe(false);
    expect(patch.spotsDateMode).toBe("range");
    expect(patch.spotsWeekdays).toEqual([6]);
    expect(patch.spotsStartTime).toBe("08:00");
    expect(patch.spotsEndTime).toBe("12:00");
    expect(patch.spotsAutoSplit).toBe(false);
    expect(patch.spotsCapacity).toBe(6);

    const state = applyPreset(
      {
        ...INITIAL_FORM_STATE,
        spotsRangeStart: "2026-12-05",
        spotsRangeEnd: "2026-12-19",
      },
      "cannery-assignment",
    );
    const sessions = generateSpotsSessions(state);
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((s) => new Date(`${s.session_date}T00:00:00`).getDay() === 6)).toBe(true);
    expect(sessions.every((s) => s.time === "08:00" && s.end_time === "12:00" && s.capacity === 6)).toBe(
      true,
    );
  });

  it("prefills Temple Cleaning Assignment as one general shift of 10 with no roles", () => {
    const t = getEventTemplate("temple-cleaning")!;
    expect(t).toBeDefined();
    expect(t.label).toBe("Temple Cleaning Assignment");
    expect(t.defaultName).toBe("Temple Cleaning Assignment");
    expect(t.catId).toBe("sessions");
    expect(t.allowGuestsDefault).toBe(false);
    expect(t.brands).toEqual(["wardsignup"]);
    expect(t.defaultDescription).toBe(
      "Sign up to help clean the temple. Pick your time. Assignments are given when you arrive.",
    );

    const { patch } = buildPreset("temple-cleaning");
    expect(patch.eventType).toBe("spots");
    expect(patch.allowGuests).toBe(false);
    expect(patch.spotsDateMode).toBe("specific");
    expect(patch.spotsPickedDates).toEqual([]);
    expect(patch.spotsSlots).toEqual([]);
    expect(patch.spotsAutoSplit).toBe(false);
    expect(patch.spotsCapacity).toBe(10);

    const state = applyPreset(INITIAL_FORM_STATE, "temple-cleaning");
    expect(state.spotsPickedDates).toEqual([]);
    expect(state.spotsSlots).toEqual([]);
    expect(generateSpotsSessions(state)).toEqual([]);

    const withDate = applyPreset(INITIAL_FORM_STATE, "temple-cleaning");
    withDate.spotsPickedDates = [
      { id: "temple-cleaning-test", date: "2026-12-15", start: "09:00", end: "11:00" },
    ];
    const sessions = generateSpotsSessions(withDate);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      session_date: "2026-12-15",
      time: "09:00",
      end_time: "11:00",
      capacity: 10,
    });
    expect(sessions[0].label).toBeUndefined();
  });

  it("prefills Meals for a family as one household per day from 5:00 PM to 6:00 PM", () => {
    const t = getEventTemplate("meals-for-a-family")!;
    expect(t).toBeDefined();
    expect(t.label).toBe("Meals for a family");
    expect(t.defaultName).toBe("Meals for a family");
    expect(t.catId).toBe("sessions");
    expect(t.allowGuestsDefault).toBe(false);
    expect(t.brands).toEqual(["wardsignup"]);

    const { patch } = buildPreset("meals-for-a-family");
    expect(patch.eventType).toBe("spots");
    expect(patch.allowGuests).toBe(false);
    expect(patch.spotsDateMode).toBe("range");
    expect(patch.spotsWeekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(patch.spotsStartTime).toBe("17:00");
    expect(patch.spotsEndTime).toBe("18:00");
    expect(patch.spotsAutoSplit).toBe(false);
    expect(patch.spotsCapacity).toBe(1);

    const state = applyPreset(
      {
        ...INITIAL_FORM_STATE,
        spotsRangeStart: "2026-12-01",
        spotsRangeEnd: "2026-12-07",
      },
      "meals-for-a-family",
    );
    const sessions = generateSpotsSessions(state);
    expect(sessions).toHaveLength(7);
    expect(sessions.every((s) => s.time === "17:00" && s.end_time === "18:00" && s.capacity === 1)).toBe(
      true,
    );
  });

  it("new template copy has no dashes, or unit, branch, or stake", () => {
    for (const key of NEW_KEYS) {
      const t = getEventTemplate(key)!;
      const copy = userFacingCopy(t.label, t.desc, t.defaultName, t.defaultDescription);
      expect(copy).not.toMatch(DASHES);
      expect(copy).not.toMatch(/\bunits?\b/i);
      expect(copy).not.toMatch(/\bbranch(es)?\b/i);
      expect(copy).not.toMatch(/\bstakes?\b/i);
    }
  });

  it("public start links keep each template through the login return path", () => {
    for (const key of NEW_KEYS) {
      const href = `/create?template=${key}`;
      expect(safeReturnPath(href)).toBe(href);
    }
  });
});
