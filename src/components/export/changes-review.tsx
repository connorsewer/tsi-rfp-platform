"use client";

import { Check, Pencil, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ChangeRow, DiffPart } from "@/lib/export/changes-view";
import { RichBlocks } from "@/components/tsi/rich-text";
import { Textarea } from "@/components/ui/textarea";

type Decide = (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }) => Promise<{ ok: boolean; message: string }>;

/** The document's words against the exported version: added words green, removed words struck. */
export function Diff({ parts }: { parts: DiffPart[] }) {
  return (
    <p className="font-reading text-reading leading-6 whitespace-pre-wrap text-pretty">
      {parts.map((p, i) =>
        p.kind === "add" ? (
          <ins key={i} className="rounded-bar bg-diff-add text-foreground no-underline">
            {p.text}
          </ins>
        ) : p.kind === "del" ? (
          <del key={i} className="rounded-bar bg-diff-del text-foreground line-through decoration-foreground/40">
            {p.text}
          </del>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

const noun = (r: ChangeRow) => (r.target_type === "content_item" ? "entry" : "answer");

function Outcome({ row }: { row: ChangeRow }) {
  if (row.decision === "accepted")
    return (
      <span className="text-table text-gov-supports">
        Accepted{row.decided ? ` by ${row.decided}` : ""}
        {row.result_version ? `, saved as version ${row.result_version}` : ""}
      </span>
    );
  return <span className="text-table text-muted-foreground">Rejected{row.decided ? ` by ${row.decided}` : ""}; the {noun(row)} kept its words</span>;
}

function ChangeCard({
  row,
  decide,
  busy,
  locked,
  onDecide,
  editing,
  setEditing,
}: {
  row: ChangeRow;
  decide: Decide;
  busy: boolean;
  locked: boolean;
  onDecide: (id: string, run: () => Promise<void>) => void;
  editing: boolean;
  setEditing: (on: boolean) => void;
}) {
  // The decision pressed, so its button alone shows the Spinner (Accept all shows its own).
  const [chose, setChose] = useState<"accepted" | "rejected" | null>(null);
  // Connor, 8 Oct: the person can change the proposal in the preview before it is saved.
  const [text, setText] = useState(row.editable);
  const on = (d: "accepted" | "rejected") => busy && chose === d;
  const act = (decision: "accepted" | "rejected") => {
    setChose(decision);
    onDecide(row.change_id, async () => {
      const r = await decide({ change_id: row.change_id, decision, seen_version: row.current_version, ...(decision === "accepted" && editing ? { edited_text: text } : {}) });
      if (r.ok) {
        setEditing(false);
        toast(r.message);
      } else toast.error(r.message);
    });
  };
  const from = row.base_version ? `version ${row.base_version}` : "a blank answer";
  const meta =
    row.source === "word"
      ? `Edited from ${from}${row.authors.length > 0 ? ` · tracked by ${row.authors.join(", ")}` : ""}`
      : row.base_version
        ? `Proposed on ${from}`
        : null;
  return (
    <li className="flex flex-col gap-2 border-t border-border py-4 first:border-t-0">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link href={row.href} className="min-w-0 rounded-xs text-table font-semibold hover:underline focus-visible:focus-ring">
          {row.target_type === "response_item" ? `${row.label} · ` : ""}
          {row.question}
        </Link>
        {meta && <span className="text-meta text-muted-foreground">{meta}</span>}
      </div>
      {row.reason && <p className="text-table text-pretty text-muted-foreground">{row.reason}</p>}
      {editing ? (
        <Textarea aria-label={`Your version of ${row.label}`} value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(14, Math.max(4, text.split("\n").length + 2))} className="font-reading text-reading leading-6" autoFocus />
      ) : (
        <Diff parts={row.parts} />
      )}
      {row.current_text !== null && (
        <div className="rounded-sm border border-gov-unverified-border bg-gov-unverified-bg px-3 py-2 text-table text-pretty">
          <p className="font-semibold">The {noun(row)} moved on to version {row.current_version} after this was proposed.</p>
          <p className="text-muted-foreground">Accepting saves these words on top as the next version; version {row.current_version} stays in the history. Its words now:</p>
          <div className="mt-1">
            <RichBlocks text={row.current_text} blockClassName="mb-2 last:mb-0" />
          </div>
        </div>
      )}
      {row.decision === "pending" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={locked || (busy && !on("accepted")) || (editing && !text.trim())} pending={on("accepted")} onClick={() => act("accepted")}>
            {!on("accepted") && <Check aria-hidden className="size-3.5" />}
            {editing ? "Accept with my edits" : "Accept"}
          </Button>
          {editing ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setText(row.editable);
              }}
            >
              Discard edits
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={locked || busy} onClick={() => setEditing(true)}>
              <Pencil aria-hidden className="size-3.5" />
              Edit
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={locked || (busy && !on("rejected"))} pending={on("rejected")} onClick={() => act("rejected")}>
            {!on("rejected") && <X aria-hidden className="size-3.5" />}
            Reject
          </Button>
        </div>
      ) : (
        <Outcome row={row} />
      )}
    </li>
  );
}

/**
 * D-178. The one review for proposed changes, whatever proposed them: an uploaded document, the
 * drafting notes, the consistency pass, chat. One per answer or entry, each accepted, edited
 * first, or rejected on its own; accepting saves the next version under the person who accepted.
 */
export function ChangesReview({ rows, decide }: { rows: ChangeRow[]; decide: Decide }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  // Cards mid-edit: Accept all would save the proposal over words the person is still changing.
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const edit = (id: string) => (on: boolean) =>
    setEditing((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const open = rows.filter((r) => r.decision === "pending");
  // A change whose answer moved on since is read on its own: Accept all leaves it.
  const ready = open.filter((r) => r.current_text === null);

  const onDecide = (id: string, run: () => Promise<void>) => {
    setBusy(id);
    start(async () => {
      await run();
      setBusy(null);
      router.refresh();
    });
  };

  const acceptAll = () => {
    setBusy("all");
    start(async () => {
      let saved = 0;
      for (const r of ready) {
        const res = await decide({ change_id: r.change_id, decision: "accepted", seen_version: r.current_version });
        if (res.ok) saved++;
        else toast.error(res.message);
      }
      if (saved) toast(`${saved} ${saved === 1 ? "change" : "changes"} accepted and saved as new versions.`);
      setBusy(null);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {ready.length > 1 && (
          <Button disabled={(pending && busy !== "all") || editing.size > 0} pending={pending && busy === "all"} onClick={acceptAll}>
            Accept all {ready.length}
          </Button>
        )}
        {ready.length > 1 && editing.size > 0 && <span className="text-table text-muted-foreground">Finish or discard your edit first.</span>}
        <span className="text-table text-muted-foreground">
          {open.length === 0 ? "Every change has been decided." : `${open.length} of ${rows.length} still to decide. Nothing changes until it is accepted.${open.length > ready.length ? ` Accept all leaves the ${open.length - ready.length} whose answer moved on since; read ${open.length - ready.length === 1 ? "it" : "each"} first.` : ""}`}
        </span>
      </div>
      <ul className="rounded-md border border-border bg-surface px-4">
        {rows.map((row) => (
          <ChangeCard key={row.change_id} row={row} decide={decide} busy={pending && busy === row.change_id} locked={pending && busy === "all"} onDecide={onDecide} editing={editing.has(row.change_id)} setEditing={edit(row.change_id)} />
        ))}
      </ul>
    </div>
  );
}
