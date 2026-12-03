/** @jest-environment node */
import { GET } from "@/app/api/events/[id]/flyer-signups/route";
import { NextRequest } from "next/server";

const mockAuth = jest.fn();
const mockCanAdmin = jest.fn();
jest.mock("@/lib/auth", () => ({ getAuthFromRequest: (...a: unknown[]) => mockAuth(...a) }));
jest.mock("@/lib/campaign-access", () => ({ userCanAdminCampaign: (...a: unknown[]) => mockCanAdmin(...a) }));
jest.mock("@/lib/campaign-brand-guard", () => ({ campaignMatchesHostBrand: () => true }));
jest.mock("@/lib/brand", () => ({ getBrandFromHost: () => ({}) }));

function client(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.select = jest.fn(() => chain);
  chain.eq = jest.fn(() => chain);
  chain.single = jest.fn(async () => ({ data: { id: "e", organization_id: "o", brand_id: null }, error: null }));
  chain.order = jest.fn(() => chain);
  chain.then = (res: (v: unknown) => unknown) => res({ data: rows, error: null });
  return { from: jest.fn(() => chain) };
}
const call = () => GET(new NextRequest("http://x/api/events/e/flyer-signups"), { params: Promise.resolve({ id: "e" }) });

describe("flyer-signups route", () => {
  it("401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue({ ok: false, message: "no", status: 401 });
    expect((await call()).status).toBe(401);
  });
  it("403 for non organizers", async () => {
    mockAuth.mockResolvedValue({ ok: true, user: { id: "u" }, supabase: client([]) });
    mockCanAdmin.mockResolvedValue(false);
    expect((await call()).status).toBe(403);
  });
  it("returns only whitelisted fields for organizers", async () => {
    mockAuth.mockResolvedValue({
      ok: true, user: { id: "u" },
      supabase: client([{ id: "1", session_id: "s", member_name: "A", signup_note: null, guest_names: [], member_email: "a@b.c", cancel_token: "t" }]),
    });
    mockCanAdmin.mockResolvedValue(true);
    const res = await call();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/a@b\.c|cancel_token|member_email/);
    expect(JSON.parse(text).signups[0].member_name).toBe("A");
  });
});
