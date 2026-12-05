/**
 * @jest-environment node
 */
import fs from "fs";
import path from "path";
import { fetchRealWards } from "@/lib/real-wards";

type Row = Record<string, unknown>;

/** Just enough of the Supabase client for fetchAllRows and listUsers. */
function fakeAdmin(tables: Record<string, Row[]>, users: Array<{ id: string; email: string }>, usersFull = true) {
  return {
    from(table: string) {
      const builder = {
        select: () => builder,
        order: () => builder,
        range: async (from: number, to: number) => ({ data: (tables[table] ?? []).slice(from, to + 1), error: null }),
      };
      return builder;
    },
    auth: {
      admin: {
        listUsers: async () => ({
          data: { users: usersFull ? users : Array.from({ length: 1000 }, (_, i) => ({ id: `x${i}`, email: null })) },
          error: null,
        }),
      },
    },
  } as never;
}

const org = (id: string, owner: string) => ({ id, created_by: owner, owner_id: owner });
const camp = (id: string, organization_id: string | null) => ({
  id, organization_id, created_by: null, user_email: null, created_at: "2026-10-01T10:00:00Z",
});

describe("fetchRealWards", () => {
  const tables = {
    organizations: [org("o-real", "u1"), org("o-team", "u2"), org("o-nosheet", "u3")],
    campaigns: [camp("c1", "o-real"), camp("c2", "o-team"), camp("c3", "o-nosheet"), camp("c4", null)],
    sessions: [{ campaign_id: "c1" }, { campaign_id: "c2" }, { campaign_id: "c4" }],
  };
  const users = [
    { id: "u1", email: "leader@example.com" },
    { id: "u2", email: "someone@wardsignup.com" },
    { id: "u3", email: "other@example.com" },
  ];

  it("returns the wards founder metrics counts, with the ids needed to place them", async () => {
    const wards = await fetchRealWards(fakeAdmin(tables, users));
    expect(wards).toEqual([{ orgId: "o-real", ownerIds: ["u1"], sheetIds: ["c1"] }]);
  });

  it("never places a handed off ward by the founder who set it up", async () => {
    const handed = {
      organizations: [{ id: "o-h", created_by: "u-founder", owner_id: "u-leader" }, { id: "o-x", created_by: "u-founder", owner_id: "u-founder" }],
      campaigns: [camp("c9", "o-h"), camp("c8", "o-x")],
      sessions: [{ campaign_id: "c9" }, { campaign_id: "c8" }],
    };
    const wards = await fetchRealWards(
      fakeAdmin(handed, [
        { id: "u-founder", email: "bondesign+x@gmail.com" },
        { id: "u-leader", email: "bishop@example.com" },
      ]),
    );
    expect(wards).toEqual([{ orgId: "o-h", ownerIds: ["u-leader"], sheetIds: ["c9"] }]);
  });

  it("returns nothing rather than a partial count when the auth user list may be cut off", async () => {
    expect(await fetchRealWards(fakeAdmin(tables, users, false))).toBeNull();
  });
});

describe("one rule for metrics and the map", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "../..", rel), "utf8");
  it("both go through computeRealWards and neither rebuilds the rule", () => {
    const metrics = read("app/api/metrics/route.ts");
    const real = read("lib/real-wards.ts");
    expect(metrics).toContain("computeRealWards(");
    expect(real).toContain("computeRealWards(");
    for (const src of [metrics, real, read("lib/geography-wards.ts")]) {
      expect(src).not.toContain("computeWardFirstEvents(");
      expect(src).not.toContain("teamSheetIds(");
    }
  });
});
