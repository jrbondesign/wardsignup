import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import AuthCallbackPage from "@/app/auth/callback/page";
import { BrandProvider } from "@/components/BrandProvider";
import { getDefaultPublicBrand } from "@/lib/brand";
import { EXPIRED_LINK_MESSAGE } from "@/lib/auth-link-errors";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
let mockSearch = "";
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(mockSearch),
}));
const mockPosthog = { capture: jest.fn(), identify: jest.fn() };
jest.mock("posthog-js/react", () => ({ usePostHog: () => mockPosthog }));

const mockGetSession = jest.fn();
jest.mock("@/lib/auth", () => ({
  createClientComponentClient: () => ({
    auth: { getSession: () => mockGetSession(), exchangeCodeForSession: jest.fn() },
  }),
}));

function jsonRes(status: number, body: unknown) {
  return { ok: status < 300, status, statusText: "", json: async () => body } as Response;
}

function renderAt(search: string) {
  mockSearch = search;
  window.history.replaceState(null, "", `/auth/callback?${search}`);
  return render(
    <BrandProvider brand={getDefaultPublicBrand()}>
      <AuthCallbackPage />
    </BrandProvider>,
  );
}

const fetchMock = jest.fn();

beforeEach(() => {
  mockRouter.replace.mockReset();
  mockGetSession.mockReset();
  mockPosthog.capture.mockReset();
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  sessionStorage.clear();
});

describe("/auth/callback emailed sign in link", () => {
  it("opening the link does not spend the token; it waits for the button", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    renderAt("token_hash=hash-open-only&type=email");

    expect(await screen.findByRole("button", { name: "Sign in to Ward Signup" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Finish signing in" })).toBeInTheDocument();
    // Give any stray effect a chance to run before asserting nothing was sent.
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("pressing the button verifies by POST and finishes sign in", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/auth/callback/exchange") return jsonRes(200, { ok: true });
      if (url === "/api/organizations/list") return jsonRes(200, { organizations: [{ id: "o1" }] });
      return jsonRes(200, {});
    });
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "a.eyJzdWIiOiJ1MSJ9.c" } },
      error: null,
    });
    renderAt("token_hash=hash-good&type=email&next=%2Fevent%2Fabc");

    fireEvent.click(await screen.findByRole("button", { name: "Sign in to Ward Signup" }));

    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/event/abc"));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/auth/callback/exchange");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ token_hash: "hash-good", type: "email" });
    expect(mockPosthog.capture).toHaveBeenCalledWith("user_signed_in", {
      method: "magic_link",
      link_type: "sign_in",
    });
    expect(window.location.search).toBe("");
  });

  it("shows a clear expired message when the token was already used", async () => {
    fetchMock.mockResolvedValue(
      jsonRes(410, { ok: false, code: "otp_expired", message: EXPIRED_LINK_MESSAGE }),
    );
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    renderAt("token_hash=hash-spent&type=email");

    fireEvent.click(await screen.findByRole("button", { name: "Sign in to Ward Signup" }));

    expect(await screen.findByText(EXPIRED_LINK_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Try Again" })).toHaveAttribute("href", "/login");
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("shows the same expired message for an otp_expired redirect", async () => {
    renderAt("error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    expect(await screen.findByText(EXPIRED_LINK_MESSAGE)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("/auth/callback emailed link on a dropped connection", () => {
  it("re enables the button so the same link can be tried again", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt("token_hash=hash-offline&type=email");

    const button = await screen.findByRole("button", { name: "Sign in to Ward Signup" });
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in to Ward Signup" })).toBeEnabled());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/auth/callback/exchange") return jsonRes(200, { ok: true });
      return jsonRes(200, { organizations: [] });
    });
    mockGetSession.mockResolvedValue({ data: { session: { access_token: "a.eyJzdWIiOiJ1MiJ9.c" } }, error: null });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Ward Signup" }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/dashboard"));
    expect(fetchMock.mock.calls.filter(([u]) => u === "/auth/callback/exchange")).toHaveLength(2);
  });
});

describe("/auth/callback user_signed_in method label", () => {
  function signedIn() {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).startsWith("/auth/callback/exchange")) return jsonRes(200, { ok: true });
      return jsonRes(200, { organizations: [] });
    });
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "a.eyJzdWIiOiJ1MyJ9.c" } },
      error: null,
    });
  }

  it("labels a co admin invite link as a magic link invite", async () => {
    signedIn();
    renderAt("token_hash=hash-invite&type=email&next=%2Forgs%2Faccept%3Ftoken%3DT1");
    fireEvent.click(await screen.findByRole("button", { name: "Sign in to Ward Signup" }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/orgs/accept?token=T1"));
    expect(mockPosthog.capture).toHaveBeenCalledWith("user_signed_in", {
      method: "magic_link",
      link_type: "invite",
    });
  });

  it("labels a Google return (?code=) as google", async () => {
    signedIn();
    renderAt("code=google-pkce-code");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/auth/callback/exchange?code=google-pkce-code");
    expect(init.method).toBe("GET");
    expect(mockPosthog.capture).toHaveBeenCalledWith("user_signed_in", { method: "google" });
    expect(mockPosthog.capture).not.toHaveBeenCalledWith(
      "user_signed_in",
      expect.objectContaining({ method: "magic_link" }),
    );
  });

  it("sends no user_signed_in when someone revisits with a session already", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "a.eyJzdWIiOiJ1NCJ9.c" } },
      error: null,
    });
    fetchMock.mockResolvedValue(jsonRes(200, { organizations: [] }));
    renderAt("");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalled());
    expect(mockPosthog.capture).not.toHaveBeenCalledWith("user_signed_in", expect.anything());
  });
});
