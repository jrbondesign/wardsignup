/**
 * @jest-environment node
 */
const verifyOtp = jest.fn();
const exchangeCodeForSession = jest.fn();
let cookieWriter: ((c: { name: string; value: string; options: Record<string, unknown> }[]) => void) | null = null;
jest.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, _key: string, opts: { cookies: { setAll: typeof cookieWriter } }) => {
    cookieWriter = opts.cookies.setAll;
    return { auth: { verifyOtp, exchangeCodeForSession } };
  },
}));

import { NextRequest } from "next/server";
import { GET, POST } from "@/app/auth/callback/exchange/route";
import { EXPIRED_LINK_MESSAGE } from "@/lib/auth-link-errors";

const ORIGIN = "https://wardsignup.com";

function getReq(search: string) {
  return new NextRequest(`${ORIGIN}/auth/callback/exchange${search}`, { method: "GET" });
}

function postReq(body: unknown, contentType = "application/json") {
  return new NextRequest(`${ORIGIN}/auth/callback/exchange`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  verifyOtp.mockReset();
  exchangeCodeForSession.mockReset();
  cookieWriter = null;
});

describe("/auth/callback/exchange", () => {
  it("never spends an emailed token on GET (link scanners only GET)", async () => {
    const res = await GET(getReq("?token_hash=abc123&type=email"));
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("still completes a Google OAuth code on GET", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const res = await GET(getReq("?code=pkce-code"));
    expect(res.status).toBe(200);
    expect(exchangeCodeForSession).toHaveBeenCalledWith("pkce-code");
  });

  it("verifies the emailed token on POST and sets the session cookies", async () => {
    verifyOtp.mockImplementation(async () => {
      cookieWriter?.([{ name: "sb-test-auth-token", value: "session", options: { path: "/" } }]);
      return { error: null };
    });
    const res = await POST(postReq({ token_hash: "abc123", type: "email" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "abc123", type: "email" });
    expect(res.headers.get("set-cookie")).toContain("sb-test-auth-token=session");
  });

  it("says the link expired or was used when Supabase rejects the token", async () => {
    verifyOtp.mockResolvedValue({
      error: { code: "otp_expired", message: "Email link is invalid or has expired", status: 403 },
    });
    const res = await POST(postReq({ token_hash: "spent", type: "email" }));
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ ok: false, code: "otp_expired", message: EXPIRED_LINK_MESSAGE });
  });

  it("rejects form posts and unknown types without touching the token", async () => {
    const form = await POST(postReq("token_hash=abc123&type=email", "application/x-www-form-urlencoded"));
    expect(form.status).toBe(415);
    const badType = await POST(postReq({ token_hash: "abc123", type: "invite" }));
    expect(badType.status).toBe(400);
    const missing = await POST(postReq({ type: "email" }));
    expect(missing.status).toBe(400);
    expect(verifyOtp).not.toHaveBeenCalled();
  });
});
