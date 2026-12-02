import { signInEventProps } from "@/lib/auth-sign-in-method";

describe("signInEventProps", () => {
  it("Google returns a PKCE code, so ?code= is google", () => {
    expect(signInEventProps({ code: "c", tokenHash: null, hasHashTokens: false, next: null })).toEqual({
      method: "google",
    });
  });

  it("our emailed sign in link (token_hash) is magic_link", () => {
    expect(signInEventProps({ code: null, tokenHash: "h", hasHashTokens: false, next: "/dashboard" })).toEqual({
      method: "magic_link",
      link_type: "sign_in",
    });
  });

  it("an invite link is a magic_link invite", () => {
    expect(
      signInEventProps({ code: null, tokenHash: "h", hasHashTokens: false, next: "/orgs/accept?token=T" }),
    ).toEqual({ method: "magic_link", link_type: "invite" });
  });

  it("a Supabase verified link (#access_token) is magic_link", () => {
    expect(signInEventProps({ code: null, tokenHash: null, hasHashTokens: true, next: null })).toEqual({
      method: "magic_link",
      link_type: "sign_in",
    });
  });

  it("nothing to label without sign in params", () => {
    expect(signInEventProps({ code: null, tokenHash: null, hasHashTokens: false, next: null })).toBeNull();
  });
});
