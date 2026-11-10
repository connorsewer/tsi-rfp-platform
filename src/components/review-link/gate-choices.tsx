"use client";

import { useId } from "react";
import { ChoiceList } from "@/components/tsi/choice-list";
import type { ChoiceList as Lists } from "@/lib/review/gate-choice-ask";

/**
 * D-402. On a one-choice gate, the expert says which choice is true for TSI: one list for each one-choice gate the item
 * asks about, above "We meet this". Nothing is chosen until they choose, and the choices are the RFP's own words.
 */
export function GateChoices({ lists, value, onChange, name, readOnly }: { lists: Lists[]; value: Record<string, string>; onChange: (gate_row: string, choice: string) => void; name: string; readOnly: boolean }) {
  const id = useId();
  if (!lists.length) return null;
  return (
    <div className="flex flex-col gap-3">
      {lists.map((l, i) => {
        const head = `${id}-${i}`;
        const ask = lists.length > 1 && l.title ? `${l.title}: which one is true for TSI, ${name}?` : `Which one is true for TSI, ${name}?`;
        const chosen = l.choices.find((c) => c.id === value[l.gate_row]);
        return (
          <div key={l.gate_row} className="flex flex-col gap-1">
            <p id={head} className="text-table font-semibold text-pretty">
              {ask}
            </p>
            {!readOnly && i === 0 && <p className="text-meta text-muted-foreground text-pretty">Choose one before We meet this. We cannot meet this as written needs no choice.</p>}
            {readOnly ? (
              <p className={chosen ? "text-table text-pretty" : "text-table text-tertiary"}>{chosen ? chosen.text : "None chosen"}</p>
            ) : (
              <ChoiceList labelledBy={head} value={value[l.gate_row] ?? ""} onValueChange={(c) => onChange(l.gate_row, c)} className="-mx-2" choices={l.choices.map((c) => ({ value: c.id, label: c.text }))} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Whether every list has a choice: "We meet this" needs one on each. */
export const allChosen = (lists: Lists[], value: Record<string, string> | undefined) => lists.every((l) => l.choices.some((c) => c.id === value?.[l.gate_row]));
