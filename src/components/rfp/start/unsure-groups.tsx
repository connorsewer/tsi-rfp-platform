"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useRecorder } from "@/components/shell/signed-in";
import { useUndo } from "@/components/shell/undo";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import type { StartUnsure, UnsureCard, UnsureMark } from "@/lib/rfp/start-unsure";

type Said = { ok: boolean; message: string; batch?: string };
type Mark = (rfp_id: string, marks: UnsureMark[]) => Promise<Said>;
type Unmark = (rfp_id: string, batch: string) => Promise<Said>;

/** A press recorded on this visit: what it did, by whom, and the batch its Undo takes back. */
interface Done {
  batch: string;
  line: string;
  /** How many rows the press named, for "Show the 8". */
  rows: number;
}

/**
 * Upload-to-draft P2 (mockup board 10): Start's unsure rows, a few cards by Signet's guess. One press marks the whole group,
 * the rows Signet is less sure of come first with "It is a question", and each press shows what it did with its Undo
 * (on the card and on the toast, ⌘Z). Without `mark` (a reader) the cards show the same counts and no buttons.
 */
export function UnsureGroups({ rfpId, unsure, mark, unmark }: { rfpId: string; unsure: StartUnsure; mark?: Mark; unmark?: Unmark }) {
  const router = useRouter();
  const { offer } = useUndo();
  const who = useRecorder("you");
  const [pending, start] = useTransition();
  const [done, setDone] = useState<Done[]>([]);
  const href = `/rfps/${rfpId}/requirements`;

  const takeBack = async (batch: string): Promise<Said> => {
    if (!unmark) return { ok: false, message: "Undo needs a person who can edit." };
    const r = await unmark(rfpId, batch);
    if (r.ok) setDone((d) => d.filter((x) => x.batch !== batch));
    router.refresh();
    return r;
  };

  // DESIGN rule 7: never disabled; a second press while one runs does nothing.
  // One press marks each row as its own guess, in one change with one Undo; a heading starts at level 1 (server side).
  const press = (marks: UnsureMark[]) => {
    if (pending || !mark) return;
    const rows = marks.reduce((n, m) => n + m.requirement_ids.length, 0);
    start(async () => {
      const r = await mark(rfpId, marks);
      if (!r.ok || !r.batch) {
        toast(r.message, { duration: 10_000 });
        return router.refresh();
      }
      const batch = r.batch;
      setDone((d) => [{ batch, line: `${r.message} By ${who}.`, rows }, ...d]);
      offer({ message: r.message, undo: () => takeBack(batch) });
      router.refresh();
    });
  };

  const unsureWords = unsure.total === 1 ? "1 row" : `${unsure.total} rows`;
  const guessWords = unsure.guessed === unsure.total ? "" : ` It has a guess for ${unsure.guessed} of them.`;

  return (
    <section aria-labelledby="unsure-title" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="unsure-title" className="text-title-sm font-semibold text-balance">
          Signet is unsure of {unsureWords}.{guessWords}
        </h2>
        <p className="text-body text-pretty text-muted-foreground">The draft does not wait for any of this. Each press is one Undo.</p>
      </div>
      {done.length > 0 && (
        <ul aria-live="polite" className="flex flex-col gap-2">
          {done.map((d) => (
            <li key={d.batch} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-4 py-2">
              <span className="min-w-0 flex-1 text-body text-pretty">{d.line}</span>
              {/* Design: each row stays in reach, to bring one back without undoing the whole press. */}
              <TextLink href={href}>{d.rows === 1 ? "Show it" : `Show the ${d.rows}`}</TextLink>
              <Button variant="ghost" className="min-h-11" onClick={() => !pending && start(async () => void (await takeBack(d.batch)))}>
                Undo
              </Button>
            </li>
          ))}
        </ul>
      )}
      {unsure.cards.map((c) => (
        <GroupCard key={c.key} card={c} href={href} canEdit={!!mark} pending={pending} press={press} />
      ))}
    </section>
  );
}

function GroupCard({ card, href, canEdit, pending, press }: { card: UnsureCard; href: string; canEdit: boolean; pending: boolean; press: (marks: UnsureMark[]) => void }) {
  const asks = card.key !== "question";
  const action =
    card.marks.length && card.press && canEdit ? (
      <Button variant="outline" aria-busy={pending || undefined} className="h-auto min-h-11 whitespace-normal text-left" onClick={() => press(card.marks)}>
        {card.press}
      </Button>
    ) : card.key === "scan" ? (
      <TextLink href={href}>Check the words</TextLink>
    ) : null;
  return (
    <Card id={`unsure-${card.key}`} title={card.title} heading="h3" actions={action} bodyClassName="p-0">
      <p className="px-4 py-3 text-body text-pretty text-muted-foreground">{card.line}</p>
      {card.lessSure.length > 0 && (
        <>
          <p className="border-t border-border px-4 py-3 text-body text-pretty">
            {card.lessSure.length + card.lessSureMore === 1 ? "Look at this one first. Signet's guess is weaker for it." : `Look at these ${card.lessSure.length + card.lessSureMore} first. Signet's guess is weaker for them.`}
          </p>
          <ul className="divide-y divide-border border-t border-border">
            {card.lessSure.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="flex min-w-0 flex-[1_1_20rem] flex-col gap-0.5">
                  {r.label && <span className="text-meta text-muted-foreground">{r.label}</span>}
                  <span className="font-reading text-body text-pretty break-words">{r.text}</span>
                </span>
                {canEdit && asks && (
                  <Button variant="outline" aria-busy={pending || undefined} className="min-h-11" onClick={() => press([{ kind: "question", requirement_ids: [r.id] }])}>
                    It is a question
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
        <span className="text-table text-muted-foreground">{card.lessSureMore > 0 ? `${card.lessSureMore} more with a weaker guess` : ""}</span>
        <TextLink href={href}>Show all {card.rowIds.length}</TextLink>
      </div>
    </Card>
  );
}
