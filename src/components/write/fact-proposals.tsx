"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { adoptProposalAct, dismissProposalAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { FactProposal } from "@/lib/facts/proposals";
import { cn } from "@/lib/utils";

const TH = "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-1.5 align-top";

type Result = { ok: boolean; message: string; admin?: true };

/**
 * D-100. Facts the library states often that the registry doesn't hold, from the model-free read
 * in lib/facts/proposals.ts. A person adds one with the value they vouch for, or dismisses it.
 * The values the answers give are shown, never taken as the fact.
 */
export function FactProposals({ proposals, people }: { proposals: FactProposal[]; people: Array<{ person_id: string; name: string }> }) {
  const [adding, setAdding] = useState<FactProposal | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (act: () => Promise<Result>, then?: () => void) =>
    start(async () => {
      const r = await withAdmin(act)();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      then?.();
      router.refresh();
    });

  return (
    <>
      <table className="w-full min-w-[960px] table-fixed border-separate border-spacing-0 text-table" aria-label="Facts the library proposes">
        <thead>
          <tr>
            <th scope="col" className={cn(TH, "w-[220px] pl-6")}>
              Figure
            </th>
            <th scope="col" className={cn(TH, "w-auto")}>
              What the library says
            </th>
            <th scope="col" className={cn(TH, "w-[96px] text-right")} title="Library answers that state a figure of this kind">
              Answers
            </th>
            <th scope="col" className={cn(TH, "w-[232px] pr-6")}>
              <span className="sr-only">Acts</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {proposals.length === 0 && (
            <tr>
              <td colSpan={4} className="px-6 py-6 text-muted-foreground">
                Nothing to propose. Every figure the library states in three or more answers is in the registry, or was dismissed.
              </td>
            </tr>
          )}
          {proposals.map((p) => (
            <tr key={p.key} className="hover:bg-surface-hover">
              <th scope="row" className={cn(TD, "pl-6 text-left font-semibold")}>
                {p.label}
              </th>
              <td className={cn(TD, "max-w-0")}>
                <span className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
                  {p.values.slice(0, 5).map((v) => (
                    <span key={v.value} title={`${v.answers} ${v.answers === 1 ? "answer states" : "answers state"} ${v.text}`}>
                      {v.text}
                      <span className="text-meta text-muted-foreground"> ×{v.answers}</span>
                    </span>
                  ))}
                  {p.values.length > 5 && <span className="text-meta text-muted-foreground">and {p.values.length - 5} more</span>}
                </span>
                {p.examples[0] && (
                  <span className="block truncate text-meta text-muted-foreground" title={p.examples[0].context}>
                    {p.examples[0].title}: “{p.examples[0].context}”
                  </span>
                )}
              </td>
              <td className={cn(TD, "text-right tabular-nums")}>{p.answers.toLocaleString()}</td>
              <td className={cn(TD, "pr-6")}>
                <span className="flex justify-end gap-1">
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => setAdding(p)}>
                    Add as fact
                  </Button>
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => dismissProposalAct(p.key))} title="Not a fact TSI keeps. It won't be proposed again.">
                    Dismiss
                  </Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AdoptDialog proposal={adding} people={people} pending={pending} onClose={() => setAdding(null)} onSave={(v) => run(() => adoptProposalAct(v), () => setAdding(null))} />
    </>
  );
}

function AdoptDialog({
  proposal,
  people,
  pending,
  onClose,
  onSave,
}: {
  proposal: FactProposal | null;
  people: Array<{ person_id: string; name: string }>;
  pending: boolean;
  onClose: () => void;
  onSave: (v: { key: string; label: string; value_text: string; where: string; owner_id: string | null }) => void;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [where, setWhere] = useState("");
  const [owner, setOwner] = useState("");
  // Fresh fields for each proposal opened.
  if (proposal && proposal.key !== shown) {
    setShown(proposal.key);
    setLabel(proposal.label);
    setValue("");
    setWhere("");
    setOwner("");
  }
  const ready = !!proposal && label.trim() && value.trim() && where.trim();
  return (
    <Dialog open={!!proposal} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add {proposal?.label.toLowerCase()} to the registry</DialogTitle>
          <DialogDescription>Give the value you can vouch for. The number check then reads it in every answer, and the {proposal?.answers} answers that state it are read against it now.</DialogDescription>
        </DialogHeader>
        <form
          id="adopt-fact"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (proposal && ready) onSave({ key: proposal.key, label, value_text: value, where, owner_id: owner || null });
          }}
        >
          <FormField label="Fact">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} />
          </FormField>
          <FormField
            label="Value"
            hint={
              proposal && (
                <span className="flex flex-wrap items-baseline gap-x-2">
                  The library says
                  {proposal.values.slice(0, 4).map((v) => (
                    <button key={v.value} type="button" onClick={() => setValue(v.text)} className="rounded-xs text-link tabular-nums underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
                      {v.text}
                    </button>
                  ))}
                </span>
              )
            }
          >
            <Input value={value} onChange={(e) => setValue(e.target.value)} className="tabular-nums" placeholder="e.g. 20" />
          </FormField>
          <FormField label="Where it comes from" hint="A document or a person, so the next check can find it.">
            <Input value={where} onChange={(e) => setWhere(e.target.value)} />
          </FormField>
          <FormField label="Owner" hint="Confirms it when it falls due. You can set this later.">
            <ChoiceSelect value={owner} onValueChange={setOwner} options={people.map((p) => ({ value: p.person_id, label: p.name }))} placeholder="Choose a person" />
          </FormField>
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="adopt-fact" disabled={pending || !ready}>
            Add to registry
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
