"use client";

import { ChoiceList } from "@/components/tsi/choice-list";
import { VERDICT_LABEL, type VerdictWord } from "@/lib/review/verdict-words";

/**
 * D-271. On a gate, the expert says for themselves whether TSI meets it as written. Nothing is
 * picked until they pick; "can't" asks for a line on why, in the field under it. D-455: "not ours" asks who should
 * answer instead, and never passes the gate.
 */
export function VerdictChoice({ labelledBy, value, onChange, disabled }: { labelledBy: string; value: VerdictWord | null; onChange: (v: VerdictWord) => void; disabled?: boolean }) {
  return (
    <ChoiceList
      labelledBy={labelledBy}
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      className="-mx-2"
      choices={[
        { value: "meets", label: VERDICT_LABEL.meets, hint: "TSI can do it as the RFP says." },
        { value: "cannot", label: VERDICT_LABEL.cannot, hint: "Say why, and what it would take." },
        { value: "not_ours", label: VERDICT_LABEL.not_ours, hint: "It is not my area. Say who should answer." },
      ]}
    />
  );
}
