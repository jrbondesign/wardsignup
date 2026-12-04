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

function setup(sessionLabels: (string | null)[], signups: number) {
  const update = jest.fn(() => ({
    eq: jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() => Promise.resolve({ data: { id: ID }, error: null })) })) })),
  }));
  (getAuthFromRequest as jest.Mock).mockResolvedValue({
    ok: true,
    user: { id: "u" },
    supabase: {
      from: (table: string) => {
        if (table === "sessions")
          return { select: () => ({ eq: () => Promise.resolve({ data: sessionLabels.map((label, i) => ({ id: `s${i}`, label })), error: null }) }) };
        if (table === "signups")
          return { select: () => ({ in: () => Promise.resolve({ count: signups, error: null }) }) };
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: ID, brand_id: "wardsignup", name: "x" }, error: null }) }) }),
          update,
        };
      },
    },
  });
  return update;
}

const call = (labels: (string | null)[]) =>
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
});
