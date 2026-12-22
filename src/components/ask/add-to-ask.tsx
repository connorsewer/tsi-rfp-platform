"use client";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAskOn } from "./ask-button";
import { openAsk, type Pin } from "./open-ask";

/** A row menu's "Add to Ask": pins the record and opens Ask, changing nothing. A viewer has it too, since it is a read. */
export function AddToAskItem({ pin }: { pin: Pin }) {
  const on = useAskOn();
  if (!on) return null;
  const press = () => {
    const rfp_id = pin.rfp_id ?? (pin.kind === "rfp" ? pin.id : /^\/rfps\/([^/?#]+)/.exec(window.location.pathname)?.[1]);
    openAsk({ view: `${window.location.pathname}${window.location.search}`, rfp_id, items: [{ ...pin, ...(rfp_id && pin.kind !== "rfp" && pin.kind !== "library" ? { rfp_id } : {}) }] });
  };
  return <DropdownMenuItem onClick={press}>Add to Ask</DropdownMenuItem>;
}

export function useRowMenu(own: boolean): boolean {
  const on = useAskOn();
  return own || on;
}
