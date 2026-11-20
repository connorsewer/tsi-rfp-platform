"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import type { StartGates } from "@/lib/extract/gate-suggested";

type Said = { ok: boolean; message: string; batch?: string };
type RecordGates = (rfp_id: string, gate_ids?: string[]) => Promise<Said>;
type Unrecord = (rfp_id: string, batch: string) => Promise<Said>;

const n = (v: number) => v.toLocaleString();

/** "Signet suggested: 20 met, 1 for a person", or the gates for a person alone once none is suggested. */
export function gatesTitle(g: Pick<StartGates, "suggested" | "forPersonTotal">): string {
  const s = g.suggested.length;
  const p = g.forPersonTotal;
  if (s > 0) return `Signet suggested: ${n(s)} met${p > 0 ? `, ${n(p)} for a person` : ""}`;
  return p === 1 ? "1 gate is for a person" : `${n(p)} gates are for a person`;
}

/**
 * Start's gates. Gates Signet suggested as met are marked in one press, a person's
 * act under their name (gate_record_suggested). After it the card says who marked how many and when, with Undo on the
 * same row and on the toast; Undo takes back each gate nobody changed since. Gates for a person link to their rows, 15 at
 * most, then "Show N more" on Requirements' gates. D-545: a gate is a record; nothing here waits on one. Without `record`
 * (a reader) the card shows the same counts and no buttons.
 */
export function GatesCard({ rfpId, gates, lastWhen, record, unrecord }: { rfpId: string; gates: StartGates; lastWhen: string | null; record?: RecordGates; unrecord?: Unrecord }) {
  const router = useRouter();
  const { offer } = useUndo();
  const [pending, start] = useTransition();
  const rows = `/rfps/${rfpId}/requirements`;
  const gatesHref = `${rows}?filter=gates`;
  const s = gates.suggested.length;
  const open = s + gates.forPersonTotal;

  const takeBack = async (batch: string): Promise<Said> => {
    if (!unrecord) return { ok: false, message: "Undo needs a person who can edit." };
    const r = await unrecord(rfpId, batch);
    router.refresh();
    return r;
  };

  // DESIGN rule 7: never disabled; a second press while one runs does nothing. The press names the gates on screen, so a
  // suggestion that arrived after the page drew is never marked unseen.
  const press = () => {
    if (pending || !record) return;
    start(async () => {
      const r = await record(rfpId, gates.suggested.map((g) => g.gate_id));
      if (!r.ok || !r.batch) {
        toast(r.message, { duration: 10_000 });
        return router.refresh();
      }
      const batch = r.batch;
      offer({ message: r.message, undo: () => takeBack(batch) });
      router.refresh();
    });
  };

  const undoLast = (batch: string) =>
    !pending &&
    start(async () => {
      const r = await takeBack(batch);
      toast(r.message, r.ok ? undefined : { duration: 10_000 });
    });

  return (
    <Card id="needs-gates" title={open > 0 ? gatesTitle(gates) : "Gates"} heading="h3" bodyClassName="p-0">
      <ul className="divide-y divide-border">
        {gates.last && (
          <li aria-live="polite" className="flex flex-wrap items-center justify-between gap-3 px-4 py-2">
            <span className="min-w-0 flex-1 text-body text-pretty">
              {n(gates.last.marked)} marked met by {gates.last.by}
              {lastWhen ? `, ${lastWhen}` : ""}.
            </span>
            <TextLink href={gatesHref}>{gates.last.marked === 1 ? "Show it" : `Show the ${n(gates.last.marked)}`}</TextLink>
            {unrecord && (
              <Button variant="ghost" className="min-h-11" onClick={() => undoLast(gates.last!.batch)}>
                Undo
              </Button>
            )}
          </li>
        )}
        {s > 0 && (
          <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span className="min-w-0 flex-1 text-body text-pretty text-muted-foreground">{record ? `${s === 1 ? "It is" : "Each is"} recorded as met under your name.` : null}</span>
            {/* Design: a group press always shows a way to see the gates it marks, each with its source line. */}
            <TextLink href={gatesHref}>{s === 1 ? "Show it" : `Show the ${n(s)}`}</TextLink>
            {record && (
              <Button variant="outline" className="min-h-11" aria-busy={pending || undefined} onClick={press}>
                {s === 1 ? "Mark it as met" : `Mark the ${n(s)} as met`}
              </Button>
            )}
          </li>
        )}
        {gates.forPerson.map((g) => (
          <li key={g.gate_id} className="flex items-baseline gap-3 px-4 py-2">
            {g.label && <span className="w-12 shrink-0 text-table tabular-nums text-muted-foreground">{g.label}</span>}
            <TextLink href={`${rows}?req=${encodeURIComponent(g.requirement_id)}`} className="min-w-0 flex-1 text-body text-pretty">
              {g.text}
            </TextLink>
          </li>
        ))}
        {gates.forPersonTotal > gates.forPerson.length && (
          <li className="px-4 py-2">
            <TextLink href={gatesHref}>Show {n(gates.forPersonTotal - gates.forPerson.length)} more</TextLink>
          </li>
        )}
      </ul>
    </Card>
  );
}
