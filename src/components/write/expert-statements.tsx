"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";
import { CheckedStatements } from "@/components/review-link/checked-statements";
import { actorName } from "@/lib/shell/people";
import { ownStatementWords, STATEMENT_LIMIT, type ShownStatement } from "@/lib/review/statement-words";
import type { SmeRow } from "@/lib/review/sme-rows";

export type StatementsAct = (rfp_id: string, sme_question_id: string, statements: Array<{ id: string | null; text: string }> | null) => Promise<{ ok: boolean; message: string }>;

/**
 * D-338. "Statements for Jen to check" on Expert questions: Signet makes them from the draft answer
 * before the question is sent, and a writer edits, removes or adds them until the expert answers.
 * Each shows the draft's words it came from (writers only). Every save sends the whole list.
 */
export function ExpertStatements({ rfpId, row, first, set, names }: { rfpId: string; row: SmeRow; first: string; set: StatementsAct; names?: Map<string, string> }) {
  const router = useRouter();
  const v = row.statements!;
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = (list: Array<{ id: string | null; text: string }> | null, done?: string) =>
    start(async () => {
      setError(null);
      const r = await set(rfpId, row.id, list);
      if (!r.ok) return setError(r.message);
      setEditing(null);
      toast.success(done ?? r.message);
      router.refresh();
    });
  const list = (items: readonly ShownStatement[]) => items.map((s) => ({ id: s.id, text: s.text }));

  if (!v.items.length) {
    return (
      <div className="flex flex-col gap-2">
        {v.can_make && v.draft ? (
          <>
            <p className="text-body text-pretty text-muted-foreground">Signet can make short statements from the draft answer for {first} to check.</p>
            <Button type="button" variant="outline" size="sm" className="self-start" pending={pending} onClick={() => save(null)}>
              Make statements from the draft
            </Button>
          </>
        ) : v.can_make ? (
          <p className="text-body text-pretty text-muted-foreground">Write a draft answer first. Then Signet can make statements for {first} to check.</p>
        ) : (
          <p className="text-body text-pretty text-muted-foreground">You can add short statements for {first} to check. They show on {first}&rsquo;s link.</p>
        )}
        {!v.can_make && addOne()}
        {error && <FormError inline>{error}</FormError>}
      </div>
    );
  }

  // Plain functions, not components: a component made in render would lose the field's focus on every key.
  function addOne() {
    if (editing === "new")
      return (
        editOne(`Statement ${v.items.length + 1}`, () => save([...list(v.items), { id: null, text }], "Statement added."))
      );
    if (v.items.length >= STATEMENT_LIMIT || !v.changeable) return null;
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => {
          setText("");
          setEditing("new");
        }}
      >
        Add a statement
      </Button>
    );
  }

  function editOne(label: string, onSave: () => void) {
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) onSave();
        }}
      >
        <Input aria-label={label} value={text} maxLength={300} autoFocus onChange={(e) => setText(e.target.value)} className="font-reading text-base pointer-fine:text-reading" />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline" size="sm" pending={pending}>
            Save
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  // Once answered, the writer reads what the expert chose.
  if (!v.changeable) return <CheckedStatements rows={v.items} />;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-meta text-muted-foreground">
        {v.items.length} of {STATEMENT_LIMIT} statements. {first} chooses Yes, No or Change on each.
      </p>
      <ol className="flex flex-col">
        {v.items.map((s, i) => (
          <li key={s.id} className="flex flex-col gap-1 border-t border-divider py-2.5">
            {editing === s.id ? (
              editOne(`Statement ${i + 1}`, () => save(list(v.items).map((x) => (x.id === s.id ? { ...x, text } : x)), "Statement saved."))
            ) : (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="flex min-w-0 flex-1 gap-2 font-reading text-reading text-pretty break-words">
                  <span aria-hidden className="text-muted-foreground tabular-nums">
                    {i + 1}.
                  </span>
                  <span className="min-w-0">{s.text}</span>
                </p>
                <span className="flex gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Edit statement ${i + 1}`}
                    onClick={() => {
                      setText(s.text);
                      setEditing(s.id);
                    }}
                  >
                    Edit
                  </Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Remove statement ${i + 1}`} pending={pending && editing === null} onClick={() => save(list(v.items).filter((x) => x.id !== s.id), "Statement removed.")}>
                    Remove
                  </Button>
                </span>
              </div>
            )}
            {s.source && <p className="font-reading text-table text-pretty text-muted-foreground">From the draft: &ldquo;{s.source}&rdquo;</p>}
            {s.changed_by && <p className="text-meta text-muted-foreground">{s.source ? "Changed" : "Written"} by {actorName(s.changed_by, names)}</p>}
          </li>
        ))}
      </ol>
      {addOne()}
      {error && <FormError inline>{error}</FormError>}
    </div>
  );
}

/**
 * D-338. "Their answer" for a question with statements: how many the expert checked (or did not),
 * each with Yes, No or Changed, then their own words without the lines the choices added.
 */
export function StatementsAnswer({ row, first }: { row: SmeRow; first: string }) {
  const items = row.statements!.items;
  const checked = items.filter((s) => s.answer).length;
  const left = items.length - checked;
  const n = (k: number) => `${k} statement${k === 1 ? "" : "s"}`;
  const words = row.answer ? ownStatementWords(row.answer.text, items) : "";
  return (
    <div className="flex flex-col gap-2">
      <p className="text-body font-semibold">{!checked ? `${first} did not check ${n(left)}` : left ? `${first} checked ${checked} of ${n(items.length)}` : `${first} checked ${n(checked)}`}</p>
      <CheckedStatements rows={items} />
      {words && (
        <div className="flex flex-col gap-1">
          <p className="text-table font-semibold">Their words</p>
          <p className="font-reading text-reading whitespace-pre-wrap text-pretty">{words}</p>
        </div>
      )}
    </div>
  );
}
