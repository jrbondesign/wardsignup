/** Remember on this device: the storage helpers (lib/remembered-signer.ts). */
import {
  REMEMBERED_SIGNER_STORAGE_KEY,
  clearRememberedSigner,
  loadRememberedSigner,
  maskEmail,
  mergeRememberedSigner,
  normalizeRememberedSigner,
  saveRememberedSigner,
  signerCardName,
} from "@/lib/remembered-signer";

beforeEach(() => window.localStorage.clear());

describe("signerCardName", () => {
  it("shows the first name and the last initial", () => {
    expect(signerCardName("Sarah Bennett")).toBe("Sarah B.");
    expect(signerCardName("  sarah   van   dyke ")).toBe("sarah D.");
    expect(signerCardName("Élodie Émond")).toBe("Élodie É.");
  });
  it("leaves a single name alone and handles empty", () => {
    expect(signerCardName("Sarah")).toBe("Sarah");
    expect(signerCardName("   ")).toBe("");
  });
});

describe("maskEmail", () => {
  it("keeps the first letter and the domain", () => {
    expect(maskEmail("sarah.bennett@gmail.com")).toBe("s****@gmail.com");
    expect(maskEmail(" A@b.co ")).toBe("A****@b.co");
  });
  it("returns nothing for a value that is not an email", () => {
    expect(maskEmail("")).toBe("");
    expect(maskEmail("sarah")).toBe("");
    expect(maskEmail("@gmail.com")).toBe("");
    expect(maskEmail("sarah@")).toBe("");
  });
  it("never contains the full local part", () => {
    expect(maskEmail("sarah.bennett@gmail.com")).not.toContain("sarah");
  });
});

describe("normalizeRememberedSigner", () => {
  it("needs a name and trims and caps the fields", () => {
    expect(normalizeRememberedSigner(null)).toBeNull();
    expect(normalizeRememberedSigner("x")).toBeNull();
    expect(normalizeRememberedSigner({ name: "  ", email: "a@b.co" })).toBeNull();
    expect(normalizeRememberedSigner({ name: " Pat  Lee ", email: " p@l.co ", phone: " 555 " })).toEqual({
      name: "Pat Lee",
      email: "p@l.co",
      phone: "555",
    });
    expect(normalizeRememberedSigner({ name: 7, email: 5 })).toBeNull();
    expect(normalizeRememberedSigner({ name: "Pat", email: "x".repeat(500) })?.email).toHaveLength(254);
  });
  it("drops a note if one was ever stored", () => {
    expect(normalizeRememberedSigner({ name: "Pat", note: "gluten free" })).toEqual({ name: "Pat", email: "", phone: "" });
  });
});

describe("storage", () => {
  it("round trips and clears", () => {
    expect(loadRememberedSigner()).toBeNull();
    saveRememberedSigner({ name: "Pat Lee", email: "p@l.co", phone: "555" });
    expect(loadRememberedSigner()).toEqual({ name: "Pat Lee", email: "p@l.co", phone: "555" });
    clearRememberedSigner();
    expect(loadRememberedSigner()).toBeNull();
    expect(window.localStorage.getItem(REMEMBERED_SIGNER_STORAGE_KEY)).toBeNull();
  });
  it("ignores corrupt storage", () => {
    window.localStorage.setItem(REMEMBERED_SIGNER_STORAGE_KEY, "{not json");
    expect(loadRememberedSigner()).toBeNull();
    window.localStorage.setItem(REMEMBERED_SIGNER_STORAGE_KEY, JSON.stringify({ email: "a@b.co" }));
    expect(loadRememberedSigner()).toBeNull();
  });
  it("does not throw when storage is blocked", () => {
    const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => saveRememberedSigner({ name: "Pat", email: "", phone: "" })).not.toThrow();
    spy.mockRestore();
    const get = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadRememberedSigner()).toBeNull();
    get.mockRestore();
  });
});

describe("mergeRememberedSigner", () => {
  const sarah = { name: "Sarah Bennett", email: "s@x.co", phone: "480" };
  it("a full form replaces everything", () => {
    expect(mergeRememberedSigner(sarah, { name: "Sarah B", email: "", phone: "" })).toEqual({ name: "Sarah B", email: "", phone: "" });
  });
  it("a form without email or phone keeps them for the same person", () => {
    expect(mergeRememberedSigner(sarah, { name: " sarah  bennett " })).toEqual({ name: "sarah bennett", email: "s@x.co", phone: "480" });
    expect(mergeRememberedSigner(sarah, { name: "Sarah Bennett", email: "new@x.co" })).toEqual({ name: "Sarah Bennett", email: "new@x.co", phone: "480" });
  });
  it("a form without email or phone drops them for a different person", () => {
    expect(mergeRememberedSigner(sarah, { name: "Tom Reed" })).toEqual({ name: "Tom Reed", email: "", phone: "" });
    expect(mergeRememberedSigner(null, { name: "Tom Reed" })).toEqual({ name: "Tom Reed", email: "", phone: "" });
  });
  it("a blank name changes nothing", () => {
    expect(mergeRememberedSigner(sarah, { name: "  " })).toBe(sarah);
    expect(mergeRememberedSigner(null, { name: "" })).toBeNull();
  });
});
