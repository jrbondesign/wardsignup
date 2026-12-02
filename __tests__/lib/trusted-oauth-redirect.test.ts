/**
 * @jest-environment node
 */

import { trustedOAuthRedirectTo } from "@/lib/auth";

describe("trustedOAuthRedirectTo", () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it("returns the allowlisted callback when the API succeeds", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ redirectTo: "https://wardsignup.com/auth/callback" }),
    });
    await expect(trustedOAuthRedirectTo()).resolves.toBe(
      "https://wardsignup.com/auth/callback",
    );
  });

  it("returns null when the API rejects an unknown host", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Unknown host" }),
    });
    await expect(trustedOAuthRedirectTo()).resolves.toBeNull();
  });

  it("returns null when the API is unreachable", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    await expect(trustedOAuthRedirectTo()).resolves.toBeNull();
  });
});
