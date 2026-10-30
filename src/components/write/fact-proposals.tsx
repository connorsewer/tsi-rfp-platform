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
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import type { FactProposal } from "@/lib/facts/proposals";
import { Tip } from "@/components/tsi/tip";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string; admin?: true };

/**
 * D-101. Facts the library states often that the registry doesn't hold, from the model-free read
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
      <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border" aria-label="Facts the library proposes">
        <TableHeader sticky>
          <TableRow>
            <TableHead className="w-[220px] @max-2xl:w-2/5">Figure</TableHead>
            <TableHead className="w-auto">What the library says</TableHead>
            <Tip describes text={"Library answers that state a figure of this kind"}><TableHead hide="2xl" numeric className="w-[96px]">
              Answers
            </TableHead></Tip>
            <TableHead className="w-[232px]">
              <span className="sr-only">Acts</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {proposals.length === 0 && <TableEmpty colSpan={4}>Nothing to propose. Every figure the library states in three or more answers is in the registry, or was dismissed.</TableEmpty>}
          {proposals.map((p) => (
            <TableRow key={p.key}>
              <TableRowHead top className="font-semibold">
                {p.label}
              </TableRowHead>
              <TableCell top className="max-w-0">
                <span className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
                  {p.values.slice(0, 5).map((v) => (
                    <Tip key={v.value} plain text={`${v.answers} ${v.answers === 1 ? "answer states" : "answers state"} ${v.text}`}><span>
                      {v.text}
                      <span className="text-meta text-muted-foreground"> ×{v.answers}</span>
                    </span></Tip>
                  ))}
                  {p.values.length > 5 && <span className="text-meta text-muted-foreground">and {p.values.length - 5} more</span>}
                </span>
                {p.examples[0] && (
                  <span className="block truncate text-meta text-muted-foreground" title={p.examples[0].context}>
                    {p.examples[0].title}: “{p.examples[0].context}”
                  </span>
                )}
              </TableCell>
              <TableCell top hide="2xl" numeric>
                {p.answers.toLocaleString()}
              </TableCell>
              <TableCell top>
                <span className="flex justify-end gap-1">
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => setAdding(p)}>
                    Add as fact
                  </Button>
                  <Tip text={"Not a fact TSI keeps. It will not be proposed again."}><Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => dismissProposalAct(p.key))}>
                    Dismiss
                  </Button></Tip>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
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
                    <button key={v.value} type="button" onClick={() => setValue(v.text)} className={cn(LINK_INLINE, "tabular-nums")}>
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
