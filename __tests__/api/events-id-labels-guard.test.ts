/**
 * @jest-environment node
 */
import { PATCH } from "@/app/api/events/[id]/route";
import { NextRequest } from "next/server";
import { getAuthFromRequest } from "@/lib/auth";
import { userCanAdminCampaign } from "@/lib/campaign-access";

jest.mock("@/lib/auth", () => ({ getAuthFromRequest: jest.fn() }));
jest.mock("@/lib/campaign-access", () => ({ userCanAdminCampaign: jest.fn(), userCanDeleteCampaign: jest.fn() }));
jest.mock("@/lib/posthog-server", () => ({ getPostHogClient: () => ({ capture: jest.fn() }) }));

const ID = "22222222-2222-2222-2222-222222222222";

type Opts = { sessionsError?: boolean; signupsError?: boolean; section?: string | null; sameCap?: boolean };
function setup(sessionLabels: (string | null)[], signups: number, o: Opts = {}) {
  const update = jest.fn(() => ({
    eq: jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() => Promise.resolve({ data: { id: ID }, error: null })) })) })),
  }));
  (getAuthFromRequest as jest.Mock).mockResolvedValue({
    ok: true,
    user: { id: "u" },
    supabase: {
      from: (table: string) => {
        if (table === "sessions")
          return { select: () => ({ eq: () => Promise.resolve(o.sessionsError ? { data: null, error: { message: "x" } } : { data: sessionLabels.map((label, i) => ({ id: `s${i}`, label, section: o.section ?? null, session_date: "2026-12-24", time: "17:00", end_time: null, capacity: o.sameCap === false && i === 1 ? 5 : 2, day_of_week: 4 })), error: null }) }) };
        if (table === "signups")
          return { select: () => ({ in: () => Promise.resolve(o.signupsError ? { count: null, error: { message: "x" } } : { count: signups, error: null }) }) };
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: ID, brand_id: "wardsignup", name: "x" }, error: null }) }) }),
          update,
        };
      },
    },
  });
  return update;
}

const call = (labels: unknown) =>
  PATCH(
    new NextRequest(`http://localhost/api/events/${ID}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Ward dinner", session_labels: labels }),
    }),
    { params: Promise.resolve({ id: ID }) },
  );

describe("PATCH /api/events/[id] slot label guard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (userCanAdminCampaign as jest.Mock).mockResolvedValue(true);
  });
  it("refuses turning labels on when signups exist", async () => {
    const update = setup([null, null], 2);
    const res = await call(["Elders", "Sisters"]);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Labels can only be added before anyone signs up/);
    expect(update).not.toHaveBeenCalled();
  });
  it("allows it with no signups", async () => {
    setup([null], 0);
    expect((await call(["Elders"])).status).toBe(200);
  });
  it("allows edits when labels were already on", async () => {
    setup(["Elders"], 4);
    expect((await call(["Elders", "Sisters"])).status).toBe(200);
  });
  it("fails closed when the sessions query errors", async () => {
    const update = setup([null], 2, { sessionsError: true });
    expect((await call(["Elders"])).status).toBe(500);
    expect(update).not.toHaveBeenCalled();
  });
  it("fails closed when the signups count errors", async () => {
    const update = setup([null], 2, { signupsError: true });
    expect((await call(["Elders"])).status).toBe(500);
    expect(update).not.toHaveBeenCalled();
  });
  it("still succeeds on query errors when no label is being set", async () => {
    setup([null], 2, { sessionsError: true, signupsError: true });
    expect((await call([null, ""])).status).toBe(200);
  });
  it("leaves class style events alone (sections)", async () => {
    setup([null, null], 2, { section: "Men" });
    expect((await call(["Class 1", "Class 2"])).status).toBe(200);
  });
  it("rejects a malformed session_labels with 400", async () => {
    setup([null], 2);
    expect((await call("Elders")).status).toBe(400);
    expect((await call([1, "a"])).status).toBe(400);
  });
});
