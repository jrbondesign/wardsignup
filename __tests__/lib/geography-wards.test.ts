/**
 * @jest-environment node
 */
import {
  buildOrganizerCitiesQuery,
  buildSheetCitiesQuery,
  mergeWardPins,
  parseWardCountRow,
  parseWardSummaryRow,
  placeWards,
  withWardSummary,
  type OrganizerCityRow,
  type SheetCityRow,
} from "@/lib/geography-wards";
import type { RealWard } from "@/lib/real-wards";
import { GEOGRAPHY_HOGQL } from "@/lib/geography-snapshot";
import { wardCountLabel } from "@/lib/geography-format";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const U1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const U2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const ward = (orgId: string, ownerIds: string[], sheetIds: string[]): RealWard => ({ orgId, ownerIds, sheetIds });
const org = (userId: string, city: string, n: number, lat = 33.4, lng = -111.8, country = "US"): OrganizerCityRow => ({
  userId, city, country, n, lat, lng,
});
const sheet = (sheetId: string, city: string, people: number, n = people, lat = 40.7, lng = -111.9): SheetCityRow => ({
  sheetId, city, country: "US", people, n, lat, lng,
});

describe("placeWards", () => {
  it("uses the organizer's own city first, even when sheet viewers are elsewhere", () => {
    const res = placeWards(
      [ward("o1", [U1], [A])],
      [org(U1, "Mesa", 5)],
      [sheet(A, "Salt Lake City", 9)],
    );
    expect(res.cities).toEqual([{ city: "Mesa", country: "US", latitude: 33.4, longitude: -111.8, wardCount: 1 }]);
    expect(res).toMatchObject({ plotted: 1, byOrganizer: 1, bySheet: 0 });
  });

  it("falls back to the most common city of the people on the ward's sheets", () => {
    const res = placeWards(
      [ward("o1", [U1], [A, B])],
      [],
      [sheet(A, "Ogden", 2), sheet(B, "Ogden", 3), sheet(B, "Dallas", 4, 4)],
    );
    expect(res.cities.map((c) => [c.city, c.wardCount])).toEqual([["Ogden", 1]]);
    expect(res).toMatchObject({ plotted: 1, byOrganizer: 0, bySheet: 1 });
  });

  it("prefers the current owner and only uses the creator when the owner has no known city", () => {
    const rows = [org(U1, "Mesa", 2), org(U2, "Dallas", 50, 32.8, -96.8)];
    expect(placeWards([ward("o1", [U1, U2], [])], rows, []).cities[0]!.city).toBe("Mesa");
    expect(placeWards([ward("o1", [U1, U2], [])], [org(U2, "Dallas", 50, 32.8, -96.8)], []).cities[0]!.city).toBe("Dallas");
  });

  it("keeps a ward with no location counted elsewhere but gives it no pin", () => {
    const res = placeWards([ward("o1", [U1], [A]), ward("o2", [U2], [B])], [org(U1, "Mesa", 1)], []);
    expect(res.plotted).toBe(1);
    expect(res.cities).toHaveLength(1);
  });

  it("drops datacenter cities and unusable points", () => {
    const res = placeWards(
      [ward("o1", [U1], [A])],
      [org(U1, "Ashburn", 50), org(U1, "Boydton", 50, 0, 0)],
      [sheet(A, "Slough", 5), sheet(A, "Mesa", 1, 1, Number.NaN, -111.8)],
    );
    expect(res.plotted).toBe(0);
  });

  it("groups wards by city and averages their points", () => {
    const res = placeWards(
      [ward("o1", [U1], []), ward("o2", [U2], [A]), ward("o3", [], [B])],
      [org(U1, "Mesa", 2, 33.0, -111.0)],
      [sheet(A, "Mesa", 1, 1, 33.2, -111.2), sheet(B, "Ogden", 1)],
    );
    expect(res.cities[0]).toEqual({ city: "Mesa", country: "US", latitude: 33.1, longitude: -111.1, wardCount: 2 });
    expect(res.cities[1]).toMatchObject({ city: "Ogden", wardCount: 1 });
  });

  it("breaks ties the same way every run", () => {
    const rows = [sheet(A, "Boise", 2, 2), sheet(A, "Albany", 2, 2)];
    const one = placeWards([ward("o1", [], [A])], [], rows);
    const two = placeWards([ward("o1", [], [A])], [], [...rows].reverse());
    expect(one.cities[0]!.city).toBe("Albany");
    expect(two.cities[0]!.city).toBe("Albany");
  });
});

describe("PostHog queries", () => {
  it("look at all time, with no 90 day window, and skip the same datacenter cities as the city query", () => {
    const org = buildOrganizerCitiesQuery([U1]);
    const sh = buildSheetCitiesQuery([A]);
    for (const q of [org, sh]) {
      expect(q).not.toMatch(/INTERVAL/i);
      expect(q).not.toContain("timestamp >=");
    }
    const dc = GEOGRAPHY_HOGQL.match(/WHERE city NOT IN \(([\s\S]*?)\)/)![1]!.replace(/\s+/g, " ").trim();
    expect(org.replace(/\s+/g, " ")).toContain(`NOT IN (${dc})`);
    expect(sh.replace(/\s+/g, " ")).toContain(`NOT IN (${dc})`);
  });

  it("leaves team members out of the sheet query and never selects an email or address", () => {
    const sh = buildSheetCitiesQuery([A]);
    expect(sh).toContain("not match(lower(coalesce(toString(person.properties.email)");
    for (const q of [sh, buildOrganizerCitiesQuery([U1])]) {
      const selected = q.slice(q.indexOf("SELECT"), q.indexOf("FROM"));
      expect(selected).not.toMatch(/email/i);
      expect(q).not.toMatch(/\$ip|address/i);
    }
  });

  it("only lets uuids into the id lists", () => {
    const q = buildSheetCitiesQuery([A, "x'); DROP"]);
    expect(q).toContain(`'${A}'`);
    expect(q).not.toContain("DROP");
    expect(buildOrganizerCitiesQuery(["nope'"])).not.toContain("nope");
  });
});

describe("parseWardSummaryRow", () => {
  it("reads the stored count and keeps only public ward city fields", () => {
    const row = {
      cities: {
        totalWards: 82,
        plottedWards: 57,
        wardCities: [
          { city: "Mesa", country: "US", latitude: 33.4, longitude: -111.8, wardCount: 3, ownerEmail: "x@y.z" },
          { city: "", country: "US", latitude: 1, longitude: 1, wardCount: 1 },
          { city: "Nowhere", country: "US", latitude: 0, longitude: 0, wardCount: 1 },
        ],
      },
    };
    expect(parseWardSummaryRow(row)).toEqual({
      totalWards: 82,
      wardCities: [{ city: "Mesa", country: "US", latitude: 33.4, longitude: -111.8, wardCount: 3 }],
    });
    expect(parseWardCountRow(row)).toBe(82);
  });
  it("still reads a row written before wards had pins", () => {
    expect(parseWardSummaryRow({ cities: { totalWards: 53, sheets: 71 } })).toEqual({ totalWards: 53 });
  });
  it("ignores a city list, zero or junk", () => {
    expect(parseWardCountRow({ cities: [{ city: "Mesa" }] })).toBeUndefined();
    expect(parseWardCountRow({ cities: { totalWards: 0 } })).toBeUndefined();
    expect(parseWardCountRow({ cities: { totalWards: "82" } })).toBeUndefined();
    expect(parseWardCountRow(null)).toBeUndefined();
  });
});

describe("mergeWardPins and withWardSummary", () => {
  const mesa = { city: "Mesa", country: "US", latitude: 33.39, longitude: -111.84, userCount: 15 };
  const wards = [
    { city: "mesa", country: "us", latitude: 33.4, longitude: -111.8, wardCount: 2 },
    { city: "Ogden", country: "US", latitude: 41.2, longitude: -111.96, wardCount: 1 },
  ];

  it("adds the ward count to an existing city pin and adds pins for ward only cities", () => {
    expect(mergeWardPins([mesa], wards)).toEqual([
      { ...mesa, wardCount: 2 },
      { city: "Ogden", country: "US", latitude: 41.2, longitude: -111.96, userCount: 0, wardCount: 1 },
    ]);
  });

  it("does not change the input and leaves cities alone without ward pins", () => {
    const input = [mesa];
    mergeWardPins(input, wards);
    expect(input[0]).not.toHaveProperty("wardCount");
    expect(mergeWardPins(input, undefined)).toBe(input);
  });

  it("puts only totalWards and city pins on the payload, never a plotted count", () => {
    const out = withWardSummary({ cities: [mesa], totalCities: 1 }, { totalWards: 82, wardCities: wards });
    expect(out.totalWards).toBe(82);
    expect(out.cities).toHaveLength(2);
    expect(out).not.toHaveProperty("plottedWards");
    expect(withWardSummary({ cities: [mesa] }, undefined)).toEqual({ cities: [mesa] });
  });
});

describe("wardCountLabel", () => {
  it("is singular for one ward", () => {
    expect(wardCountLabel(1)).toBe("ward");
    expect(wardCountLabel(2)).toBe("wards");
    expect(wardCountLabel(82)).toBe("wards");
  });
});
