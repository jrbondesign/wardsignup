/**
 * Remember on this device. After a completed signup the browser keeps the
 * signer's name, email and phone in localStorage so the next signup form, on
 * any sheet, can show a visible "Signing up as" card with those details
 * prefilled. Nothing here is sent to the server, and the note is never kept.
 * "Not you?" clears it.
 *
 * The reminder cron still reads only the signup row's member_email.
 */

export const REMEMBERED_SIGNER_STORAGE_KEY = "ws_remembered_signer_v1";

export type RememberedSigner = { name: string; email: string; phone: string };

/** What a form submitted. A field the form has no input for is left out. */
export type SubmittedSigner = { name: string; email?: string; phone?: string };

const MAX_NAME = 100;
const MAX_EMAIL = 254;
const MAX_PHONE = 40;

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** Trim and cap a signer. Null when there is no name, because the card needs a person. */
export function normalizeRememberedSigner(raw: unknown): RememberedSigner | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = clean(r.name, MAX_NAME);
  if (!name) return null;
  return { name, email: clean(r.email, MAX_EMAIL), phone: clean(r.phone, MAX_PHONE) };
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Some browsers block storage entirely. Remembering is optional.
    return null;
  }
}

export function loadRememberedSigner(): RememberedSigner | null {
  try {
    const raw = storage()?.getItem(REMEMBERED_SIGNER_STORAGE_KEY);
    return raw ? normalizeRememberedSigner(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveRememberedSigner(signer: RememberedSigner): void {
  try {
    storage()?.setItem(REMEMBERED_SIGNER_STORAGE_KEY, JSON.stringify(signer));
  } catch {
    // Quota or private mode: skip quietly.
  }
}

export function clearRememberedSigner(): void {
  try {
    storage()?.removeItem(REMEMBERED_SIGNER_STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/**
 * The saved person after a completed signup. A form without an email or phone
 * input (the "also bringing" form has only a name) keeps the saved email and
 * phone when the name is the same person, and drops them when it is not.
 */
export function mergeRememberedSigner(
  previous: RememberedSigner | null,
  submitted: SubmittedSigner,
): RememberedSigner | null {
  const name = clean(submitted.name, MAX_NAME);
  if (!name) return previous;
  const samePerson = previous !== null && previous.name.toLowerCase() === name.toLowerCase();
  return {
    name,
    email: submitted.email !== undefined ? clean(submitted.email, MAX_EMAIL) : samePerson ? previous.email : "",
    phone: submitted.phone !== undefined ? clean(submitted.phone, MAX_PHONE) : samePerson ? previous.phone : "",
  };
}

/** "Sarah Bennett" becomes "Sarah B.", and a single name stays as it is. */
export function signerCardName(name: string): string {
  const parts = clean(name, MAX_NAME).split(" ").filter(Boolean);
  if (parts.length < 2) return parts[0] ?? "";
  const initial = Array.from(parts[parts.length - 1])[0]?.toUpperCase() ?? "";
  return `${parts[0]} ${initial}.`;
}

/** "sarah.bennett@gmail.com" becomes "s****@gmail.com". Empty when it is not an email. */
export function maskEmail(email: string): string {
  const value = clean(email, MAX_EMAIL);
  const at = value.lastIndexOf("@");
  if (at < 1 || at === value.length - 1) return "";
  return `${Array.from(value)[0]}****${value.slice(at)}`;
}
