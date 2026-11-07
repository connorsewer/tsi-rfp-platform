"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { RecordsAs } from "@/components/tsi/human-act";
import { FormError } from "@/components/tsi/form-error";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { choiceWords } from "@/lib/extract/choice-words";

type Said = { ok: boolean; message: string; gate_id?: string };
export type OneGateAct = (rfp_id: string, formData: FormData) => Promise<Said>;
export type SeparateAct = (rfp_id: string, gate_id: string) => Promise<{ ok: boolean; message: string }>;

/**
 * D-402. "Make one gate…" on the selection bar: the picked "Select one" rows become one gate. The first row, in the list's
 * order, keeps its gate and lists every choice; the others are recorded Not a gate. Only a person makes the group, and
 * the server refuses rows under different headings, a decided gate, or a gate out with an expert, in words that say why.
 */
export function MakeOneGate({ rfpId, rows, make, separate, onDone }: { rfpId: string; rows: Array<{ id: string; name: string; text: string }>; make: OneGateAct; separate?: SeparateAct; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  if (rows.length < 2) return null;
  const [kept, ...others] = rows;
  const go = () => {
    if (pending) return;
    setError(null);
    const fd = new FormData();
    fd.set("requirement_ids", rows.map((r) => r.id).join(","));
    start(async () => {
      const r = await make(rfpId, fd);
      if (!r.ok) return setError(r.message);
      const gate = r.gate_id;
      if (separate && gate) offer({ message: r.message, undo: async () => { const u = await separate(rfpId, gate); router.refresh(); return u; } });
      else toast(r.message);
      setOpen(false);
      onDone();
      router.refresh();
    });
  };
  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => (setError(null), setOpen(true))} className="max-sm:border-border-strong max-sm:bg-surface max-sm:text-foreground max-sm:shadow-raised">
        Make one gate…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Make one gate</DialogTitle>
            <DialogDescription className="text-pretty">
              The first row, {kept!.name} {choiceWords(kept!.text)}, stays the gate, and the other {others.length === 1 ? "row becomes a choice" : `${others.length} become choices`} in it.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1 pl-4 text-table text-pretty text-muted-foreground">
            {others.map((r) => (
              <li key={r.id} className="list-disc">
                <span className="font-mono text-meta">{r.name}</span> {choiceWords(r.text)}
              </li>
            ))}
          </ul>
          {error && <FormError>{error}</FormError>}
          <DialogFooter className="flex-col gap-2 sm:flex-col sm:items-end">
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="button" pending={pending} onClick={go}>
                Make one gate
              </Button>
            </div>
            <RecordsAs actorName="you" className="text-meta" />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** D-402: on a gate that lists choices, the choices once, and "Undo: make 4 gates again" while no expert is asked. */
export function GateChoicesLine({ rfpId, gateId, choices, separate, split }: { rfpId: string; gateId: string; choices: Array<{ name: string; text: string }>; separate?: SeparateAct; split?: Array<{ choice: string; names: string[] }> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const n = choices.length;
  return (
    <div className="flex flex-col gap-1 text-table">
      <span>One of {n} choices. The other {n - 1}:</span>
      <ul className="flex flex-col gap-0.5 pl-4 text-pretty text-muted-foreground">
        {choices.slice(1).map((c) => (
          <li key={c.name} className="list-disc">
            <span className="font-mono text-meta">{c.name}</span> {choiceWords(c.text)}
          </li>
        ))}
      </ul>
      {split && split.length > 1 && (
        <p className="text-pretty text-attention">
          The experts named different choices: {split.map((s) => `${s.names.join(" and ")}, ${choiceWords(s.choice)}`).join("; ")}. Record a gate decision.
        </p>
      )}
      {separate && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="w-fit max-sm:min-h-11"
          pending={pending}
          onClick={() =>
            start(async () => {
              const r = await separate(rfpId, gateId);
              toast(r.message, r.ok ? undefined : { duration: 10_000 });
              router.refresh();
            })
          }
        >
          Undo: make {n} gates again
        </Button>
      )}
    </div>
  );
}

/** D-402: on a row whose gate is a choice in another, where that gate is. */
export function ChoiceOfLine({ keptName, href }: { keptName: string; href: string }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-table text-muted-foreground">
      <span>A choice in the gate on {keptName}</span>
      <TextLink href={href}>Show {keptName}</TextLink>
    </p>
  );
}
