"use client";

import { useCallback, useEffect, useState } from "react";
import {
  clearRememberedSigner,
  loadRememberedSigner,
  mergeRememberedSigner,
  saveRememberedSigner,
  type RememberedSigner,
  type SubmittedSigner,
} from "@/lib/remembered-signer";
import type { EventPageState } from "./useEventPageState";

/**
 * Remember on this device (lib/remembered-signer.ts) for the public event
 * page. It reads the saved signer after mount, so the server render and the
 * first paint match, fills the forms with it and shows the "Signing up as"
 * card. A completed signup saves, and "Not you?" clears.
 */
export function useRememberedSigner(h: Pick<EventPageState, "setFormData" | "setItemFormData" | "setCustomItem">) {
  const { setFormData, setItemFormData, setCustomItem } = h;
  const [signer, setSigner] = useState<RememberedSigner | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** Bumps on "Not you?" and "Edit details" so the name field, once on screen, can take focus. */
  const [nameFocusKey, setNameFocusKey] = useState(0);

  useEffect(() => {
    const saved = loadRememberedSigner();
    if (!saved) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable in the browser after mount, which keeps the server render and first paint the same
    setSigner(saved);
    // Only fill a form the person has not started.
    setFormData((p) => (p.name || p.email || p.phone ? p : { ...p, name: saved.name, email: saved.email, phone: saved.phone }));
    setItemFormData((p) => (p.name || p.email ? p : { ...p, name: saved.name, email: saved.email }));
    setCustomItem((p) => (p.name ? p : { ...p, name: saved.name }));
  }, [setFormData, setItemFormData, setCustomItem]);

  /** Call after a signup is confirmed. Returns the person now saved. */
  const rememberSigner = useCallback(
    (submitted: SubmittedSigner): RememberedSigner | null => {
      const next = mergeRememberedSigner(loadRememberedSigner(), submitted);
      if (next) saveRememberedSigner(next);
      setSigner(next);
      setDetailsOpen(false);
      return next;
    },
    [],
  );

  /** One tap: forget the person on this device and empty their fields. */
  const forgetSigner = useCallback(() => {
    clearRememberedSigner();
    setSigner(null);
    setDetailsOpen(false);
    setFormData((p) => ({ ...p, name: "", email: "", phone: "" }));
    setItemFormData((p) => ({ ...p, name: "", email: "" }));
    setCustomItem((p) => ({ ...p, name: "" }));
    setNameFocusKey((k) => k + 1);
  }, [setFormData, setItemFormData, setCustomItem]);

  /** "Edit details": show the fields and move focus into them, since the button leaves the page. */
  const editDetails = useCallback(() => {
    setDetailsOpen(true);
    setNameFocusKey((k) => k + 1);
  }, []);

  /**
   * Whether the detail fields show. They stay behind "Edit details" so the
   * full email is not on screen, except when there is no saved email: then
   * the email field shows so the person can add one.
   */
  const fieldsVisible = (hasEmailField: boolean) =>
    signer === null || detailsOpen || (hasEmailField && !signer.email);

  return {
    signer,
    detailsOpen,
    openDetails: () => setDetailsOpen(true),
    editDetails,
    nameFocusKey,
    rememberSigner,
    forgetSigner,
    fieldsVisible,
  };
}

export type RememberedSignerState = ReturnType<typeof useRememberedSigner>;
