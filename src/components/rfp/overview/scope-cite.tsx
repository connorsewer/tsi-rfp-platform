"use client";

import { useQueryState } from "nuqs";
import { CitePill } from "@/components/evidence/cite-pill";

/** C7: the buyer's scope sentence cites its page with the page's own pill, which opens the evidence panel beside it. */
export function ScopeCite({ ev, file, locator }: { ev: string; file: string | null; locator: string | null }) {
  const [open, setEv] = useQueryState("ev");
  const where = [file, locator].filter(Boolean).join(", ");
  return (
    <CitePill label={`Source: ${where || "the RFP's files"}. Opens in the evidence panel`} tip={{ title: file ?? "The RFP's files", detail: locator ?? undefined }} pressed={open === ev} align="start" onPress={() => void setEv(ev)}>
      {locator ?? "1"}
    </CitePill>
  );
}
