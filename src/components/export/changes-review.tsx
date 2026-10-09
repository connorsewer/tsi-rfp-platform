"use client";

import { Check, Pencil, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ChangeRow, DiffPart } from "@/lib/export/changes-view";
import type { ChangeHome, TouchedEntry } from "@/lib/library/change-home";
import type { FactHome, TouchedFact } from "@/lib/facts/fact-home";
import { lobLabel } from "@/lib/library/labels";
import { RichBlocks } from "@/components/tsi/rich-text";
import { Textarea } from "@/components/ui/textarea";

type Decide = (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }) => Promise<{ ok: boolean; message: string; touched?: TouchedEntry[]; facts?: TouchedFact[] }>;
/** Writer view W2: where an accepted answer change lives in the library. */
type Place = (change_id: string, content_item_id: string, home: ChangeHome) => Promise<{ ok: boolean; message: string }>;
type PlaceFact = (change_id: string, fact_id: string, home: FactHome) => Promise<{ ok: boolean; message: string }>;
/** What an accepted change touched: library entries, and registry facts it gave a new figure. */
type Placed = { entries: TouchedEntry[]; facts: TouchedFact[] };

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

/** One thing a change touched, and the ways it can go. A choice without `run` records nothing. */
interface Home {
  key: string;
  name: ReactNode;
  note?: string;
  choices: Array<{ label: string; run?: () => Promise<{ ok: boolean; message: string }>; done?: string }>;
}

/**
 * Writer view W2, "Where should the change live?" The answer keeps its words whatever is chosen.
 * The first choice is the default and records nothing for an entry ("This RFP only"); for a fact it
 * keeps the new figure on this RFP. Shown once, right after the accept.
 */
function ChangeHomes({ homes, lead }: { homes: Home[]; lead: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const choose = (h: Home, c: Home["choices"][number]) => {
    const run = c.run;
    if (!run) return setDone((d) => ({ ...d, [h.key]: c.done ?? "" }));
    setBusy(`${h.key}:${c.label}`);
    start(async () => {
      const r = await run();
      if (r.ok) {
        setDone((d) => ({ ...d, [h.key]: r.message }));
        router.refresh();
      } else toast.error(r.message);
      setBusy(null);
    });
  };
  const on = (h: Home, label: string) => pending && busy === `${h.key}:${label}`;
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border bg-muted px-3 py-2">
      <p className="text-table font-semibold">Where should the change live?</p>
      <p className="text-table text-pretty text-muted-foreground">{lead}</p>
      <ul className="flex flex-col gap-2">
        {homes.map((h) => (
          <li key={h.key} className="flex flex-col gap-1">
            {h.name}
            {done[h.key] ? (
              <span className="text-table text-gov-supports">{done[h.key]}</span>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {h.choices.map((c, i) => (
                    <Button key={c.label} size="sm" variant={i === 0 ? "ghost" : "outline"} disabled={pending && !on(h, c.label)} pending={on(h, c.label)} onClick={() => choose(h, c)}>
                      {c.label}
                    </Button>
                  ))}
                </div>
                {h.note && <span className="text-meta text-muted-foreground">{h.note}</span>}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const entryLink = (id: string, title: string) => (
  <Link href={`/content/${id}`} className="w-fit rounded-xs text-table hover:underline focus-visible:focus-ring">
    {title}
  </Link>
);

/** The touched entries and facts as choices, run through the page's two acts. */
function homesFor(changeId: string, placed: Placed, place: Place | undefined, placeFact: PlaceFact | undefined): Home[] {
  const entries: Home[] = place
    ? placed.entries.map((e) => ({
        key: `entry:${e.content_item_id}`,
        name: entryLink(e.content_item_id, e.title),
        choices: [
          { label: "This RFP only", done: "Kept for this RFP only." },
          { label: "New variant", run: () => place(changeId, e.content_item_id, "variant") },
          { label: e.can_update ? "Update the entry" : `Send to ${e.owner_name ?? "the owner"} to update`, run: () => place(changeId, e.content_item_id, "update") },
        ],
      }))
    : [];
  const facts: Home[] = placeFact
    ? placed.facts.map((f) => ({
        key: `fact:${f.fact_id}`,
        name: (
          <span className="text-table">
            {f.label}: <span className="text-muted-foreground line-through decoration-foreground/40">{f.was}</span> {f.now}
          </span>
        ),
        note: f.update === "kb" ? "This fact comes from the KB registry file, so a new value goes in there." : undefined,
        choices: [
          { label: "Keep for this RFP", run: () => placeFact(changeId, f.fact_id, "keep") },
          ...(f.line_of_business ? [{ label: `Add a scoped fact for ${lobLabel(f.line_of_business)}`, run: () => placeFact(changeId, f.fact_id, "scoped") }] : []),
          ...(f.update === "kb" ? [] : [{ label: f.update === "direct" ? "Update the fact" : `Send to ${f.steward_name ?? "a super admin"} to update`, run: () => placeFact(changeId, f.fact_id, "update") }]),
        ],
      }))
    : [];
  return [...entries, ...facts];
}

function leadFor(placed: Placed): string {
  const e = placed.entries.length > 0;
  const f = placed.facts.length > 0;
  const said = e && f ? "The words you changed came from the library and state a fact the registry holds." : e ? "The words you changed came from the library." : "The figure you changed is one the facts registry holds.";
  const kept = e && f ? "the library and the registry stay" : e ? `the ${placed.entries.length === 1 ? "entry stays" : "entries stay"}` : "the registry stays";
  return `${said} The answer keeps your words either way; ${kept} as ${e && !f && placed.entries.length === 1 ? "it is" : f && !e ? "it is" : "they are"} unless you choose otherwise.`;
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
  onPlaced: (placed: Placed) => void;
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
        if (r.touched?.length || r.facts?.length) onPlaced({ entries: r.touched ?? [], facts: r.facts ?? [] });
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
      {row.blocked.length > 0 && row.decision === "pending" && (
        <div className="rounded-sm border border-gov-blocked/30 bg-gov-blocked/10 px-3 py-2 text-table text-pretty">
          <p className="font-semibold text-gov-blocked">
            {`This change adds ${row.blocked.length === 1 ? "a claim" : "claims"} TSI can't make: ${row.blocked.map((c) => `“${c}”`).join(", ")}.`}
          </p>
          <p className="text-muted-foreground">Edit {row.blocked.length === 1 ? "it" : "them"} out before accepting, or reject the change. Accept all leaves it.</p>
        </div>
      )}
      {row.decision === "pending" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={locked || (busy && !on("accepted")) || (editing && !text.trim()) || (!editing && row.blocked.length > 0)} pending={on("accepted")} onClick={() => act("accepted")}>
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
export function ChangesReview({ rows, decide, place, placeFact }: { rows: ChangeRow[]; decide: Decide; place?: Place; placeFact?: PlaceFact }) {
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
  const [homes, setHomes] = useState<Array<{ change_id: string; title: string; placed: Placed }>>([]);
  const homesOf = (id: string) => homes.find((h) => h.change_id === id);
  const shown = new Set(rows.map((r) => r.change_id));
  const gone = homes.filter((h) => !shown.has(h.change_id));
  const choice = (change_id: string, placed: Placed) => {
    const list = homesFor(change_id, placed, place, placeFact);
    return list.length ? <ChangeHomes homes={list} lead={leadFor(placed)} /> : null;
  };
  const open = rows.filter((r) => r.decision === "pending");
  // A change whose answer moved on since is read on its own, and one that adds a blocked claim (D-086) is never kept: Accept all leaves both.
  const ready = open.filter((r) => r.current_text === null && r.blocked.length === 0);
  const movedOn = open.filter((r) => r.current_text !== null).length;
  const blockedCount = open.filter((r) => r.blocked.length > 0).length;
  const left = [
    movedOn ? `the ${movedOn} whose answer moved on since; read ${movedOn === 1 ? "it" : "each"} first` : null,
    blockedCount ? `the ${blockedCount} that would add a claim TSI can't make; edit ${blockedCount === 1 ? "it" : "each"} out or reject ${blockedCount === 1 ? "it" : "them"}` : null,
  ].filter(Boolean);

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
      let kept = 0;
      for (const r of ready) {
        const res = await decide({ change_id: r.change_id, decision: "accepted", seen_version: r.current_version });
        if (!res.ok) {
          toast.error(res.message);
          continue;
        }
        saved++;
        // Writer view W2: Accept all takes each choice's first answer. A changed figure is kept for this RFP alone,
        // so the number check reads it green here and nowhere else; library entries stay as they are.
        for (const f of placeFact ? (res.facts ?? []) : []) {
          const k = await placeFact!(r.change_id, f.fact_id, "keep");
          if (k.ok) kept++;
          else toast.error(k.message);
        }
      }
      if (saved) toast(`${saved} ${saved === 1 ? "change" : "changes"} accepted and saved as new versions.${kept ? ` ${kept} changed ${kept === 1 ? "figure is" : "figures are"} kept for this RFP alone; Facts lists ${kept === 1 ? "it" : "them"} under values for one RFP.` : ""}`);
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
          {rows.length === 0 ? "Nothing is waiting." : open.length === 0 ? "Every change has been decided." : `${open.length} of ${rows.length} still to decide. Nothing changes until it is accepted.${left.length ? ` Accept all leaves ${left.join(", and ")}.` : ""}`}
        </span>
      </div>
      {gone.map((h) => (
        <div key={h.change_id} className="flex flex-col gap-1">
          <p className="text-table text-muted-foreground">Accepted: {h.title}</p>
          {choice(h.change_id, h.placed)}
        </div>
      ))}
      {rows.length > 0 && (
        <ul className="rounded-md border border-border bg-surface px-4">
          {rows.map((row) => (
            <ChangeCard
              key={row.change_id}
              row={row}
              decide={decide}
              onPlaced={(placed) => setHomes((prev) => [...prev.filter((h) => h.change_id !== row.change_id), { change_id: row.change_id, title: `${row.target_type === "response_item" ? `${row.label} · ` : ""}${row.question}`, placed }])}
              busy={pending && busy === row.change_id}
              locked={pending && busy === "all"}
              onDecide={onDecide}
              editing={editing.has(row.change_id)}
              setEditing={edit(row.change_id)}
            >
              {homesOf(row.change_id) && choice(row.change_id, homesOf(row.change_id)!.placed)}
            </ChangeCard>
          ))}
        </ul>
      )}
    </div>
  );
}
