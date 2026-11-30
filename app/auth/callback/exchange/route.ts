import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@/lib/types";
import { EXPIRED_LINK_MESSAGE, isExpiredOrUsedLinkError } from "@/lib/auth-link-errors";

export const dynamic = "force-dynamic";

type OtpType = "email" | "signup" | "recovery" | "email_change" | "magiclink";
const OTP_TYPES: ReadonlySet<string> = new Set<OtpType>([
  "email",
  "signup",
  "recovery",
  "email_change",
  "magiclink",
]);

function supabaseFor(request: NextRequest, response: { current: NextResponse }) {
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(
          cookiesToSet: {
            name: string;
            value: string;
            options: Record<string, unknown>;
          }[],
        ) {
          cookiesToSet.forEach(({ name, value, options }) => {
            response.current.cookies.set(name, value, options as never);
          });
        },
      },
    },
  );
}

/**
 * Server-side PKCE completion (Google OAuth). The browser sends cookies set by
 * createBrowserClient (code verifier + chunks); exchangeCodeForSession must run
 * where those cookies are visible, so /auth/callback calls this same origin.
 *
 * Emailed sign in links (token_hash) are never verified on GET. Outlook Safe
 * Links, Defender and other link scanners open every link in an email, and a
 * GET that spends the one time token signs the scanner in and leaves the real
 * person with an expired link. Those links finish through POST below, which
 * /auth/callback only sends after a person presses the sign in button.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const token_hash = url.searchParams.get("token_hash");

  if (!code) {
    if (token_hash) {
      return NextResponse.json(
        {
          ok: false as const,
          message: "Open the link from your email and press the sign in button.",
        },
        { status: 405, headers: { Allow: "POST" } },
      );
    }
    return NextResponse.json(
      { ok: false as const, message: "Missing auth parameters" },
      { status: 400 },
    );
  }

  const response = { current: NextResponse.json({ ok: true as const }) };
  const supabase = supabaseFor(request, response);
  try {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      return NextResponse.json(
        { ok: false as const, message: error.message },
        { status: 400 },
      );
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "Authentication failed";
    return NextResponse.json({ ok: false as const, message }, { status: 500 });
  }
  return response.current;
}

/**
 * Completes an emailed sign in link. Requires a JSON body, so another site
 * cannot submit it with a plain form post and a cross origin fetch is stopped
 * at the CORS preflight.
 */
export async function POST(request: NextRequest) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return NextResponse.json(
      { ok: false as const, message: "Unsupported request" },
      { status: 415 },
    );
  }

  let body: { token_hash?: unknown; type?: unknown };
  try {
    body = (await request.json()) as { token_hash?: unknown; type?: unknown };
  } catch {
    body = {};
  }
  const token_hash = typeof body.token_hash === "string" ? body.token_hash : "";
  const type = typeof body.type === "string" ? body.type : "";
  if (!token_hash || !OTP_TYPES.has(type)) {
    return NextResponse.json(
      { ok: false as const, message: "Missing auth parameters" },
      { status: 400 },
    );
  }

  const response = { current: NextResponse.json({ ok: true as const }) };
  const supabase = supabaseFor(request, response);
  try {
    const { error } = await supabase.auth.verifyOtp({
      token_hash,
      type: type as OtpType,
    });
    if (error) {
      const expired = isExpiredOrUsedLinkError(error as { code?: string; message?: string });
      return NextResponse.json(
        {
          ok: false as const,
          code: expired ? "otp_expired" : (error as { code?: string }).code,
          message: expired ? EXPIRED_LINK_MESSAGE : error.message,
        },
        { status: expired ? 410 : 400 },
      );
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "Authentication failed";
    return NextResponse.json({ ok: false as const, message }, { status: 500 });
  }
  return response.current;
}
