"use client";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAskOn } from "./ask-button";
import { openAsk, type Pin } from "./open-ask";

/**
 * R2: a row menu's "Add to Ask". It pins the row's record to Ask's tray and opens Ask, and changes
 * nothing: Ask reads the record as the person when a message is sent. A viewer has it too, since it
 * is a read. While Ask is off it isn't there.
 */
export function AddToAskItem({ pin }: { pin: Pin }) {
  const on = useAskOn();
  if (!on) return null;
  const press = () => {
    // A task, milestone or question is on the RFP whose page this is, unless the row says otherwise.
    const rfp_id = pin.rfp_id ?? (pin.kind === "rfp" ? pin.id : /^\/rfps\/([^/?#]+)/.exec(window.location.pathname)?.[1]);
    openAsk({ view: `${window.location.pathname}${window.location.search}`, rfp_id, items: [{ ...pin, ...(rfp_id && pin.kind !== "rfp" && pin.kind !== "library" ? { rfp_id } : {}) }] });
  };
  return <DropdownMenuItem onClick={press}>Add to Ask</DropdownMenuItem>;
}

/** Whether a row menu has anything for this person: their own items, or Add to Ask. */
export function useRowMenu(own: boolean): boolean {
  const on = useAskOn();
  return own || on;
}
