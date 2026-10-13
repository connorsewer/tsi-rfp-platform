"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { FormField } from "@/components/tsi/form-field";
import { ActFooter, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";

const HOLDS = [
  { value: "tsi", label: "TSI" },
  { value: "platform", label: "A TSI platform or system" },
  { value: "vendor", label: "A vendor or partner" },
] as const;

/**
 * D-194 3e (design audit C10, C11): on a gate that reads unmet for lack of TSI evidence, one link
 * standing alone opens a short form. What holds it is asked every time, so a vendor's authorization
 * is never stored as TSI's. The proposer's name sits above the button.
 */
export function ProposeFact({ rfpId, gateId, actorName, propose }: { rfpId: string; gateId: string; actorName: string; propose: (rfp_id: string, formData: FormData) => Promise<GateActionResult> }) {
  const [open, setOpen] = useState(false);
  const [statement, setStatement] = useState("");
  const [holder, setHolder] = useState("");
  const [said, setSaid] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { pending, run } = useActSubmit(rfpId, propose, () => {
    setStatement("");
    setHolder("");
    setSaid("");
    setOpen(false);
  });
  const missing = !statement.trim() ? "Say what's true first." : !holder ? "Pick what holds it." : null;

  if (!open)
    return (
      <Button type="button" variant="link" size="xs" className="w-fit px-0" onClick={() => setOpen(true)}>
        Propose a fact
      </Button>
    );

  return (
    <form
      className="flex flex-col gap-3 border-t border-border pt-3"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        run(new FormData(e.currentTarget), setError);
      }}
    >
      <h3 className="text-table font-semibold">Propose a fact</h3>
      <input type="hidden" name="gate_id" value={gateId} />
      <input type="hidden" name="holder" value={holder} />
      <FormField label="What's true">
        <Input name="statement" value={statement} onChange={(e) => setStatement(e.target.value)} autoComplete="off" placeholder="The Genesis platform is FedRAMP Moderate authorized." autoFocus />
      </FormField>
      <div className="flex flex-col gap-1.5" role="group" aria-labelledby={`${id}-holds`}>
        <span id={`${id}-holds`} className="text-table font-semibold">
          What holds it
        </span>
        <RadioGroup value={holder} onValueChange={(x) => setHolder(String(x))} className="gap-2">
          {HOLDS.map((h) => (
            <Label key={h.value} className="flex items-center gap-2 font-normal">
              <RadioGroupItem value={h.value} />
              {h.label}
            </Label>
          ))}
        </RadioGroup>
      </div>
      <FormField label="Who said so" optional>
        <Input name="said_by" value={said} onChange={(e) => setSaid(e.target.value)} autoComplete="off" placeholder="Casey Lyons, on a call Oct 9" />
      </FormField>
      <p className={HELP}>Goes to a super admin to confirm on Facts. Nothing changes until they do.</p>
      <ActFooter act="Send for confirmation" verb="Proposed as" actorName={actorName} pending={pending} missing={missing} error={error} />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-fit"
        onClick={() => {
          setOpen(false);
          setError(null);
        }}
      >
        Cancel
      </Button>
    </form>
  );
}
