"use client";

import { useSyncExternalStore } from "react";

/** A phone is a screen under 40rem (Tailwind's `max-sm`), not a narrow pane: a list squeezed beside the RFP's pages on a desktop stays a desktop list. */
const PHONE = "(width < 40rem)";

/** D-286: true on a phone. The server and the first paint say false, so a desktop never flashes the phone parts. */
export function usePhone() {
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia(PHONE);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}
