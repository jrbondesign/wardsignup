/**
 * Remember on this device, on the public event page (EventPageClient): the
 * "Signing up as" card, prefilled details behind "Edit details", Not you?,
 * the note never carried over, and every sheet type (single session, sessions
 * and spots modal, bring a dish items, also bringing write in).
 */
import { cleanup, render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { PublicEventPageData } from "@/lib/public-event-page";
import { REMEMBERED_SIGNER_STORAGE_KEY } from "@/lib/remembered-signer";

const mockPosthog = { capture: jest.fn(), identify: jest.fn(), getFeatureFlag: jest.fn(), featureFlags: { hasLoadedFlags: true } };
jest.mock("posthog-js/react", () => ({ usePostHog: () => mockPosthog }));
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("next/image", () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: ({ priority, fill, ...props }: Record<string, unknown>) => <img {...(props as object)} />,
}));
let mockCurrentPage: unknown = null;
jest.mock("@/lib/public-event-page", () => {
  const actual = jest.requireActual("@/lib/public-event-page");
  return { ...actual, loadPublicEventPage: jest.fn(async () => mockCurrentPage) };
});
jest.mock("@/lib/supabase", () => ({ supabase: {} }));

import EventPageClient from "@/components/event/EventPageClient";
import { BrandProvider } from "@/components/BrandProvider";
import { getDefaultPublicBrand } from "@/lib/brand";

const ID = "11111111-1111-1111-1111-111111111111";
const SARAH = { name: "Sarah Bennett", email: "sarah.bennett@gmail.com", phone: "(480) 555 0199" };

const session = (id: string, date: string | null, time = "18:00") =>
  ({ id, campaign_id: ID, capacity: 50, session_date: date, day_of_week: 6, time, signups: [] }) as never;

const rsvpPage = (date: string | null): PublicEventPageData => ({
  event: { id: ID, name: "Ward Party", description: "Come", event_type: "rsvp", show_signups_publicly: false },
  eventType: "rsvp",
  sessions: [session("s1", date)],
  items: [],
  customSignups: [],
});

const spotsPage = (date: string | null): PublicEventPageData => ({
  event: { id: ID, name: "Temple Cleaning", description: "Help", event_type: "spots", show_signups_publicly: false },
  eventType: "spots",
  sessions: [session("s1", date, "08:00"), session("s2", date, "10:00")],
  items: [],
  customSignups: [],
});

const itemsPage = (): PublicEventPageData => ({
  event: { id: ID, name: "Ward Potluck", description: "Eat", event_type: "items", show_signups_publicly: false, allow_custom_items: true },
  eventType: "items",
  sessions: [],
  items: [{ id: "i1", campaign_id: ID, label: "Rolls", item_limit: 5, section: null, sort_order: 1, created_at: "", item_signups: [] }] as never,
  customSignups: [],
});

let fetchMock: jest.Mock;
const callsTo = (path: string) => fetchMock.mock.calls.filter((c) => String(c[0]) === path);
const bodyOf = (call: unknown[]) => JSON.parse((call[1] as { body: string }).body);
const stored = () => JSON.parse(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY) ?? "null");
const save = (v: object = SARAH) => window.localStorage.setItem(REMEMBERED_SIGNER_STORAGE_KEY, JSON.stringify(v));

async function renderPage(page: PublicEventPageData) {
  mockCurrentPage = page;
  render(
    <BrandProvider brand={getDefaultPublicBrand()}>
      <EventPageClient eventId={ID} initialPage={page} initialCover={null} />
    </BrandProvider>,
  );
  await act(async () => {});
}

const card = () => screen.queryByTestId("remembered-signer-card");
const nameField = () => screen.queryByPlaceholderText("First and last name");

beforeEach(() => {
  window.scrollTo = jest.fn() as never;
  window.localStorage.clear();
  mockPosthog.getFeatureFlag.mockReturnValue("control");
  mockRouter.push.mockReset();
  fetchMock = jest.fn(async (url: string) => ({
    ok: true,
    json: async () =>
      String(url) === "/api/signups/bulk" ? { primary_cancel_token: "tok", results: [{ session_id: "s1" }] } : {},
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(cleanup);

describe("single session sheet (rsvp)", () => {
  it("first visit: no card, an empty form, and nothing saved", async () => {
    await renderPage(rsvpPage("2099-01-10"));
    expect(card()).toBeNull();
    expect(nameField()).toHaveValue("");
    expect(screen.getByPlaceholderText("you@example.com")).toHaveValue("");
    expect(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY)).toBeNull();
  });

  it("a completed signup saves name, email and phone, never the note", async () => {
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.change(nameField()!, { target: { value: SARAH.name } });
    fireEvent.change(screen.getByPlaceholderText("you@example.com"), { target: { value: SARAH.email } });
    fireEvent.change(screen.getByPlaceholderText("(555) 123-4567"), { target: { value: SARAH.phone } });
    fireEvent.change(screen.getByPlaceholderText(/Anything you'd like to share/), { target: { value: "Allergic to nuts" } });
    await act(async () => {
      fireEvent.submit(nameField()!.closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/signups/bulk")).toHaveLength(1));
    expect(stored()).toEqual(SARAH);
    expect(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY)).not.toContain("nuts");
    expect(bodyOf(callsTo("/api/signups/bulk")[0]).signup_note).toBe("Allergic to nuts");
  });

  it("a failed signup saves nothing", async () => {
    fetchMock.mockImplementation(async () => ({ ok: false, json: async () => ({ error: "Full" }) }));
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.change(nameField()!, { target: { value: SARAH.name } });
    await act(async () => {
      fireEvent.submit(nameField()!.closest("form")!);
    });
    expect(await screen.findByText("Full")).toBeInTheDocument();
    expect(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY)).toBeNull();
  });

  it("return visit: the card names the person with a masked email, and the full email is not on screen", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    const c = card()!;
    expect(c).toHaveTextContent("Signing up as Sarah B.");
    expect(c).toHaveTextContent("s****@gmail.com");
    expect(c).toHaveTextContent("A reminder will go to this email before your time.");
    expect(within(c).getByRole("button", { name: "Not you?" })).toBeInTheDocument();
    expect(within(c).getByRole("button", { name: "Edit details" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("sarah.bennett@gmail.com");
    // Name and masked email stay out of session replay and click capture.
    expect(c).toHaveClass("ph-no-capture");
    expect(nameField()).toBeNull();
    expect(screen.queryByPlaceholderText("you@example.com")).toBeNull();
    // The note is a fresh, empty field.
    expect(screen.getByPlaceholderText(/Anything you'd like to share/)).toHaveValue("");
  });

  it("return visit: submitting without opening the details sends the saved details", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign Up" }));
      fireEvent.submit(card()!.closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/signups/bulk")).toHaveLength(1));
    expect(bodyOf(callsTo("/api/signups/bulk")[0])).toMatchObject({
      member_name: SARAH.name,
      member_email: SARAH.email,
      member_phone: SARAH.phone,
    });
    expect(bodyOf(callsTo("/api/signups/bulk")[0]).signup_note).toBeUndefined();
  });

  it("Edit details shows the prefilled, editable fields, and a submitted edit becomes the saved person", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(nameField()).toHaveValue(SARAH.name);
    expect(screen.getByPlaceholderText("you@example.com")).toHaveValue(SARAH.email);
    expect(screen.getByPlaceholderText("(555) 123-4567")).toHaveValue(SARAH.phone);
    expect(within(card()!).queryByRole("button", { name: "Edit details" })).toBeNull();
    // The button that was tapped is gone, so focus moves into the name field instead of dropping to the page.
    expect(document.activeElement).toBe(nameField());

    fireEvent.change(screen.getByPlaceholderText("you@example.com"), { target: { value: "sarah.new@gmail.com" } });
    fireEvent.change(screen.getByPlaceholderText("(555) 123-4567"), { target: { value: "" } });
    await act(async () => {
      fireEvent.submit(nameField()!.closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/signups/bulk")).toHaveLength(1));
    expect(stored()).toEqual({ ...SARAH, email: "sarah.new@gmail.com", phone: "" });
  });

  it("editing and leaving without submitting keeps the saved person", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(nameField()!, { target: { value: "Someone Else" } });
    cleanup();
    expect(stored()).toEqual(SARAH);
    await renderPage(rsvpPage("2099-01-10"));
    expect(card()).toHaveTextContent("Signing up as Sarah B.");
  });

  it("Not you? clears the saved person and the fields, hides the card and focuses the name", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.click(within(card()!).getByRole("button", { name: "Not you?" }));
    expect(card()).toBeNull();
    expect(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY)).toBeNull();
    expect(nameField()).toHaveValue("");
    expect(screen.getByPlaceholderText("you@example.com")).toHaveValue("");
    expect(screen.getByPlaceholderText("(555) 123-4567")).toHaveValue("");
    expect(document.activeElement).toBe(nameField());
    // A later visit stays empty until a signup is completed.
    cleanup();
    await renderPage(rsvpPage("2099-01-10"));
    expect(card()).toBeNull();
    expect(nameField()).toHaveValue("");
  });

  it("Not you? after Edit details also empties the edited fields", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(nameField()!, { target: { value: "Sarah Edited" } });
    fireEvent.click(within(card()!).getByRole("button", { name: "Not you?" }));
    expect(nameField()).toHaveValue("");
    expect(screen.getByPlaceholderText("you@example.com")).toHaveValue("");
  });

  it("an undated sheet does not promise a reminder", async () => {
    save();
    await renderPage(rsvpPage(null));
    expect(card()).toHaveTextContent("s****@gmail.com");
    expect(card()).not.toHaveTextContent("reminder");
  });

  it("a saved person with no email shows the email field and no masked line", async () => {
    save({ name: "Sarah Bennett", email: "", phone: "" });
    await renderPage(rsvpPage("2099-01-10"));
    expect(card()).toHaveTextContent("Signing up as Sarah B.");
    expect(card()).not.toHaveTextContent("reminder");
    expect(within(card()!).queryByRole("button", { name: "Edit details" })).toBeNull();
    expect(screen.getByPlaceholderText("you@example.com")).toHaveValue("");
    expect(nameField()).toHaveValue("Sarah Bennett");
  });

  it("ignores corrupt storage and still shows an empty form", async () => {
    window.localStorage.setItem(REMEMBERED_SIGNER_STORAGE_KEY, "{oops");
    await renderPage(rsvpPage("2099-01-10"));
    expect(card()).toBeNull();
    expect(nameField()).toHaveValue("");
  });

  it("the copy says no dashes and never says unit", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    const text = card()!.textContent ?? "";
    expect(text).not.toMatch(/[-\u2013\u2014]/);
    expect(text.toLowerCase()).not.toContain("unit");
  });
});

describe("sessions and spots sheet (modal)", () => {
  async function openModal() {
    // Recurring slots, no calendar: pick a slot, then Continue.
    const slot = (await screen.findAllByText(/8:00 AM/))[0];
    fireEvent.click(slot);
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    return screen.findByText("Complete your sign up");
  }

  it("a different sheet on the same device shows the card, prefilled, in the modal", async () => {
    save();
    await renderPage(spotsPage("2099-01-10"));
    await openModal();
    const c = card()!;
    expect(c).toHaveTextContent("Signing up as Sarah B.");
    expect(c).toHaveTextContent("s****@gmail.com");
    expect(screen.queryByPlaceholderText("John Doe")).toBeNull();
    fireEvent.click(within(c).getByRole("button", { name: "Edit details" }));
    expect(screen.getByPlaceholderText("John Doe")).toHaveValue(SARAH.name);
    expect(document.activeElement).toBe(screen.getByPlaceholderText("John Doe"));
    expect(screen.getByPlaceholderText("john@example.com")).toHaveValue(SARAH.email);
    expect(screen.getByPlaceholderText("(555) 123-4567")).toHaveValue(SARAH.phone);
  });

  it("first visit shows the empty modal form and a completed signup saves the person", async () => {
    await renderPage(spotsPage("2099-01-10"));
    await openModal();
    expect(card()).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("John Doe"), { target: { value: SARAH.name } });
    fireEvent.change(screen.getByPlaceholderText("john@example.com"), { target: { value: SARAH.email } });
    await act(async () => {
      fireEvent.submit(screen.getByPlaceholderText("John Doe").closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/signups/bulk")).toHaveLength(1));
    expect(stored()).toEqual({ ...SARAH, phone: "" });
  });

  it("Not you? in the modal empties it and focuses the name", async () => {
    save();
    await renderPage(spotsPage("2099-01-10"));
    await openModal();
    fireEvent.click(within(card()!).getByRole("button", { name: "Not you?" }));
    expect(card()).toBeNull();
    expect(screen.getByPlaceholderText("John Doe")).toHaveValue("");
    expect(document.activeElement).toBe(screen.getByPlaceholderText("John Doe"));
    expect(stored()).toBeNull();
  });
});

describe("bring a dish sheet (items)", () => {
  const claim = () => fireEvent.click(screen.getByRole("button", { name: "Claim" }));
  // The claim form, not the "also bringing" form at the bottom of the page.
  const claimForm = () => screen.getByRole("button", { name: "Confirm" }).closest("form")!;
  const claimCard = () => within(claimForm()).queryByTestId("remembered-signer-card");
  const claimName = () => within(claimForm()).queryByPlaceholderText("First and last name");

  it("claim form: card with masked email, details behind Edit details, no reminder promise", async () => {
    save();
    await renderPage(itemsPage());
    claim();
    const c = claimCard()!;
    expect(c).toHaveTextContent("Signing up as Sarah B.");
    expect(c).toHaveTextContent("s****@gmail.com");
    expect(c).not.toHaveTextContent("reminder");
    expect(claimName()).toBeNull();
    fireEvent.click(within(c).getByRole("button", { name: "Edit details" }));
    expect(claimName()).toHaveValue(SARAH.name);
    expect(within(claimForm()).getByPlaceholderText("you@example.com")).toHaveValue(SARAH.email);
    expect(screen.getByPlaceholderText(/scrambled eggs/)).toHaveValue("");
  });

  it("a claim saves name and email, keeps the saved phone, and leaves the note out", async () => {
    save();
    await renderPage(itemsPage());
    claim();
    fireEvent.change(screen.getByPlaceholderText(/scrambled eggs/), { target: { value: "Two dozen" } });
    await act(async () => {
      fireEvent.submit(screen.getByPlaceholderText(/scrambled eggs/).closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/item-signups")).toHaveLength(1));
    expect(bodyOf(callsTo("/api/item-signups")[0])).toMatchObject({ member_name: SARAH.name, member_email: SARAH.email, signup_note: "Two dozen" });
    expect(stored()).toEqual(SARAH);
    expect(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY)).not.toContain("dozen");
    // The form resets for the next claim, with the person still shown and the note empty.
    claim();
    expect(claimCard()).toHaveTextContent("Signing up as Sarah B.");
    expect(screen.getByPlaceholderText(/scrambled eggs/)).toHaveValue("");
  });

  it("a first claim saves the person and the next claim on the page shows the card", async () => {
    await renderPage(itemsPage());
    claim();
    expect(claimCard()).toBeNull();
    fireEvent.change(claimName()!, { target: { value: "Pat Lee" } });
    fireEvent.change(within(claimForm()).getByPlaceholderText("you@example.com"), { target: { value: "pat@lee.co" } });
    await act(async () => {
      fireEvent.submit(claimForm());
    });
    await waitFor(() => expect(callsTo("/api/item-signups")).toHaveLength(1));
    expect(stored()).toEqual({ name: "Pat Lee", email: "pat@lee.co", phone: "" });
    claim();
    expect(claimCard()).toHaveTextContent("Signing up as Pat L.");
  });

  it("Not you? on a claim clears the saved person", async () => {
    save();
    await renderPage(itemsPage());
    claim();
    fireEvent.click(within(claimCard()!).getByRole("button", { name: "Not you?" }));
    expect(claimCard()).toBeNull();
    expect(card()).toBeNull();
    expect(stored()).toBeNull();
    expect(claimName()).toHaveValue("");
    expect(document.activeElement).toBe(claimName());
  });

  it("also bringing form: card with the name only, no email shown", async () => {
    save();
    await renderPage(itemsPage());
    const form = screen.getByPlaceholderText(/trailer/).closest("form")!;
    const c = within(form).getByTestId("remembered-signer-card");
    expect(c).toHaveTextContent("Signing up as Sarah B.");
    expect(c).not.toHaveTextContent("gmail");
    expect(within(form).queryByPlaceholderText("First and last name")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/trailer/), { target: { value: "Extra chairs" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    await waitFor(() => expect(callsTo("/api/item-signups")).toHaveLength(1));
    expect(bodyOf(callsTo("/api/item-signups")[0])).toMatchObject({ member_name: SARAH.name, custom_label: "Extra chairs" });
    // Same person: email and phone stay saved.
    expect(stored()).toEqual(SARAH);
  });
});

describe("what it never touches", () => {
  it("sends nothing extra to the server: the signup body has the same fields as before", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    await act(async () => {
      fireEvent.submit(card()!.closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/signups/bulk")).toHaveLength(1));
    expect(Object.keys(bodyOf(callsTo("/api/signups/bulk")[0])).sort()).toEqual(
      ["campaign_id", "guest_names", "idempotency_key", "member_email", "member_name", "member_phone", "session_ids", "signup_retry"].sort(),
    );
    expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes("remember"))).toBe(true);
  });

  it("never sends the saved details to analytics", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    await act(async () => {
      fireEvent.submit(card()!.closest("form")!);
    });
    await waitFor(() => expect(callsTo("/api/signups/bulk")).toHaveLength(1));
    const sent = JSON.stringify(mockPosthog.capture.mock.calls);
    expect(sent).not.toContain("sarah.bennett");
    expect(sent).not.toContain("Bennett");
  });
});

describe("email hint next to the card", () => {
  it("is hidden while a saved email shows, because the card already promises the reminder", async () => {
    save();
    await renderPage(rsvpPage("2099-01-10"));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(screen.getByPlaceholderText("you@example.com")).toHaveValue(SARAH.email);
    expect(screen.queryByTestId("signer-email-hint")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("you@example.com"), { target: { value: "" } });
    expect(screen.getByTestId("signer-email-hint")).toBeInTheDocument();
  });

  it("still shows on a first visit", async () => {
    await renderPage(rsvpPage("2099-01-10"));
    expect(screen.getByTestId("signer-email-hint")).toBeInTheDocument();
  });
});
