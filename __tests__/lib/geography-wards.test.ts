/**
 * @jest-environment node
 */
import {
  buildWardSheetsQuery,
  countWards,
  parseWardCountRow,
  wardNameKey,
  type WardSheet,
} from "@/lib/geography-wards";
import { GEOGRAPHY_HOGQL } from "@/lib/geography-snapshot";
import { wardCountLabel } from "@/lib/geography-format";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const E = "55555555-5555-4555-8555-555555555555";

function sheet(id: string, org: string | null, createdBy: string | null = null): WardSheet {
  return { id, organization_id: org, created_by: createdBy, user_email: null };
}

describe("wardNameKey", () => {
  it("folds case, spacing and punctuation", () => {
    expect(wardNameKey("  Mesa 5th   Ward. ")).toBe("mesa 5th ward");
    expect(wardNameKey("mesa 5th ward")).toBe("mesa 5th ward");
  });
  it("treats blank or missing as not set", () => {
    expect(wardNameKey("   ")).toBeNull();
    expect(wardNameKey(null)).toBeNull();
  });
});

describe("countWards", () => {
  it("counts organizations that share a Ward/Unit once", () => {
    const res = countWards({
      sheetIds: [A, B, C],
      sheets: [sheet(A, "org-rs"), sheet(B, "org-eq"), sheet(C, "org-other")],
      wardNameByOrgId: new Map([
        ["org-rs", "Sweetwater Branch"],
        ["org-eq", "sweetwater  branch"],
        ["org-other", "Mesa 5th Ward"],
      ]),
    });
    expect(res).toEqual({ totalWards: 2, sheets: 3, organizations: 3, mergedByWardName: 1 });
  });

  it("counts an organization without a Ward/Unit as its own ward, once across its sheets", () => {
    const res = countWards({
      sheetIds: [A, B, C],
      sheets: [sheet(A, "org-1"), sheet(B, "org-1"), sheet(C, "org-2")],
      wardNameByOrgId: new Map([["org-1", null]]),
    });
    expect(res.totalWards).toBe(2);
    expect(res.mergedByWardName).toBe(0);
  });

  it("counts a sheet with no organization by its creator", () => {
    const res = countWards({
      sheetIds: [A, B, C],
      sheets: [sheet(A, null, "user-1"), sheet(B, null, "user-1"), sheet(C, null, "user-2")],
      wardNameByOrgId: new Map(),
    });
    expect(res.totalWards).toBe(2);
  });

  it("ignores ids that are not sheets (deleted, or excluded upstream) and repeated ids", () => {
    const res = countWards({
      sheetIds: [A, A, D, E],
      sheets: [sheet(A, "org-1")],
      wardNameByOrgId: new Map(),
    });
    expect(res).toEqual({ totalWards: 1, sheets: 1, organizations: 1, mergedByWardName: 0 });
  });
});

describe("buildWardSheetsQuery", () => {
  it("uses the same window, events and datacenter filter as the city query", () => {
    const q = buildWardSheetsQuery([]);
    expect(q).toContain("INTERVAL 90 DAY");
    for (const ev of ["event_created", "signup_completed", "item_signup_completed", "signup_created", "item_signup_created"]) {
      expect(q).toContain(`'${ev}'`);
      expect(GEOGRAPHY_HOGQL).toContain(`'${ev}'`);
    }
    const dc = GEOGRAPHY_HOGQL.match(/WHERE city NOT IN \(([\s\S]*?)\)/)![1]!.replace(/\s+/g, " ").trim();
    expect(q.replace(/\s+/g, " ")).toContain(`NOT IN (${dc})`);
  });

  it("leaves out test ward sheets and drops anything that is not a uuid", () => {
    const q = buildWardSheetsQuery([A, "x'); DROP"]);
    expect(q).toContain(`NOT IN ('${A}')`);
    expect(q).not.toContain("DROP");
  });
});

describe("parseWardCountRow", () => {
  it("reads the stored count", () => {
    expect(parseWardCountRow({ cities: { totalWards: 82, sheets: 90 } })).toBe(82);
  });
  it("ignores a city list, zero or junk", () => {
    expect(parseWardCountRow({ cities: [{ city: "Mesa" }] })).toBeUndefined();
    expect(parseWardCountRow({ cities: { totalWards: 0 } })).toBeUndefined();
    expect(parseWardCountRow({ cities: { totalWards: "82" } })).toBeUndefined();
    expect(parseWardCountRow(null)).toBeUndefined();
  });
});

describe("wardCountLabel", () => {
  it("is singular for one ward", () => {
    expect(wardCountLabel(1)).toBe("ward");
    expect(wardCountLabel(2)).toBe("wards");
    expect(wardCountLabel(82)).toBe("wards");
  });
});
