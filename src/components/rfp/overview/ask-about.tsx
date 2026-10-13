"use client";

import { useAskOn } from "@/components/ask/ask-button";
import { openAsk } from "@/components/ask/open-ask";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

/**
 * D-193 C8: "Ask about this" on one of what the system noticed. It pins the finding to Ask's tray and
 * opens Ask on the Overview; Ask reads it through the Overview's view, as the person, when a message
 * is sent. It changes nothing, so a viewer has it too. While Ask is off it isn't there (IX-05).
 */
export function AskAbout({ rfpId, findingKey, text }: { rfpId: string; findingKey: string; text: string }) {
  const on = useAskOn();
  if (!on) return null;
  const label = text.length > 60 ? `${text.slice(0, 58).trimEnd()}…` : text;
  const press = () => openAsk({ view: `/rfps/${rfpId}/overview`, rfp_id: rfpId, items: [{ kind: "finding", id: findingKey, rfp_id: rfpId, label }] });
  return (
    <button type="button" onClick={press} aria-label={`Ask about this: ${label}`} className={cn(LINK_ALONE, "text-table whitespace-nowrap")}>
      Ask about this
    </button>
  );
}
