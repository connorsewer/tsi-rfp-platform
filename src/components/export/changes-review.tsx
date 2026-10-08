"use client";

import { Check, Pencil, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ChangeRow, DiffPart } from "@/lib/export/changes-view";
import type { ChangeHome, TouchedEntry } from "@/lib/library/change-home";
import { RichBlocks } from "@/components/tsi/rich-text";
import { Textarea } from "@/components/ui/textarea";

type Decide = (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }) => Promise<{ ok: boolean; message: string; touched?: TouchedEntry[] }>;
/** Writer view W2: where an accepted answer change lives in the library. */
type Place = (change_id: string, content_item_id: string, home: ChangeHome) => Promise<{ ok: boolean; message: string }>;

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

/**
 * Writer view W2, "Where should the change live?" The answer keeps its words whatever is chosen;
 * This RFP only is the default and records nothing. Shown once, right after the accept.
 */
function ChangeHomes({ changeId, entries, place }: { changeId: string; entries: TouchedEntry[]; place: Place }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const choose = (e: TouchedEntry, home: ChangeHome) => {
    setBusy(`${e.content_item_id}:${home}`);
    start(async () => {
      const r = await place(changeId, e.content_item_id, home);
      if (r.ok) {
        setDone((d) => ({ ...d, [e.content_item_id]: r.message }));
        router.refresh();
      } else toast.error(r.message);
      setBusy(null);
    });
  };
  const on = (e: TouchedEntry, home: ChangeHome) => pending && busy === `${e.content_item_id}:${home}`;
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border bg-muted px-3 py-2">
      <p className="text-table font-semibold">Where should the change live?</p>
      <p className="text-table text-pretty text-muted-foreground">
        The words you changed came from the library. The answer keeps them either way; the {entries.length === 1 ? "entry stays" : "entries stay"} as {entries.length === 1 ? "it is" : "they are"} unless you choose otherwise.
      </p>
      <ul className="flex flex-col gap-2">
        {entries.map((e) => (
          <li key={e.content_item_id} className="flex flex-col gap-1">
            <Link href={`/content/${e.content_item_id}`} className="w-fit rounded-xs text-table hover:underline focus-visible:focus-ring">
              {e.title}
            </Link>
            {done[e.content_item_id] ? (
              <span className="text-table text-gov-supports">{done[e.content_item_id]}</span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDone((d) => ({ ...d, [e.content_item_id]: "Kept for this RFP only." }))}>
                  This RFP only
                </Button>
                <Button size="sm" variant="outline" disabled={pending && !on(e, "variant")} pending={on(e, "variant")} onClick={() => choose(e, "variant")}>
                  New variant
                </Button>
                <Button size="sm" variant="outline" disabled={pending && !on(e, "update")} pending={on(e, "update")} onClick={() => choose(e, "update")}>
                  {e.can_update ? "Update the entry" : `Send to ${e.owner_name ?? "the owner"} to update`}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChangeCard({
  row,
  decide,
  onPlaced,
  busy,
  locked,
  onDecide,
  editing,
  setEditing,
  children,
}: {
  row: ChangeRow;
  decide: Decide;
  onPlaced: (entries: TouchedEntry[]) => void;
  busy: boolean;
  locked: boolean;
  onDecide: (id: string, run: () => Promise<void>) => void;
  editing: boolean;
  setEditing: (on: boolean) => void;
  children?: ReactNode;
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
        if (r.touched?.length) onPlaced(r.touched);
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
      {children}
    </li>
  );
}

/**
 * D-178. The one review for proposed changes, whatever proposed them: an uploaded document, the
 * drafting notes, the consistency pass, chat. One per answer or entry, each accepted, edited
 * first, or rejected on its own; accepting saves the next version under the person who accepted.
 */
export function ChangesReview({ rows, decide, place }: { rows: ChangeRow[]; decide: Decide; place?: Place }) {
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
  // Writer view W2: the choice under each accepted change that touched the library. Held here, not on the
  // card, because a list of waiting changes drops the card once it is accepted.
  const [homes, setHomes] = useState<Array<{ change_id: string; title: string; entries: TouchedEntry[] }>>([]);
  const homesOf = (id: string) => homes.find((h) => h.change_id === id);
  const shown = new Set(rows.map((r) => r.change_id));
  const gone = homes.filter((h) => !shown.has(h.change_id));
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
          {rows.length === 0 ? "Nothing is waiting." : open.length === 0 ? "Every change has been decided." : `${open.length} of ${rows.length} still to decide. Nothing changes until it is accepted.${open.length > ready.length ? ` Accept all leaves the ${open.length - ready.length} whose answer moved on since; read ${open.length - ready.length === 1 ? "it" : "each"} first.` : ""}`}
        </span>
      </div>
      {place &&
        gone.map((h) => (
          <div key={h.change_id} className="flex flex-col gap-1">
            <p className="text-table text-muted-foreground">Accepted: {h.title}</p>
            <ChangeHomes changeId={h.change_id} entries={h.entries} place={place} />
          </div>
        ))}
      {rows.length > 0 && (
        <ul className="rounded-md border border-border bg-surface px-4">
          {rows.map((row) => (
            <ChangeCard
              key={row.change_id}
              row={row}
              decide={decide}
              onPlaced={(entries) => setHomes((prev) => [...prev.filter((h) => h.change_id !== row.change_id), { change_id: row.change_id, title: `${row.target_type === "response_item" ? `${row.label} · ` : ""}${row.question}`, entries }])}
              busy={pending && busy === row.change_id}
              locked={pending && busy === "all"}
              onDecide={onDecide}
              editing={editing.has(row.change_id)}
              setEditing={edit(row.change_id)}
            >
              {place && homesOf(row.change_id) && <ChangeHomes changeId={row.change_id} entries={homesOf(row.change_id)!.entries} place={place} />}
            </ChangeCard>
          ))}
        </ul>
      )}
    </div>
  );
}
