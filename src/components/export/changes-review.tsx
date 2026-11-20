"use client";

import { Card } from "@/components/tsi/card";
import { Check, CheckCheck, ChevronRight, Pencil, X } from "lucide-react";
import { FormError } from "@/components/tsi/form-error";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ChangeRow, DiffPart } from "@/lib/export/changes-view";
import { markedParts, type MarkedPart } from "@/lib/export/diff-marks";
import type { ChangeHome, TouchedEntry } from "@/lib/library/change-home";
import type { FactHome, TouchedFact } from "@/lib/facts/fact-home";
import { lobLabel } from "@/lib/library/labels";
import { RichBlocks } from "@/components/tsi/rich-text";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { ANSWERS_PAGE } from "@/lib/changes/no-redo";
import { useCanWrite } from "@/components/shell/who-can";
import { useHeld, useUndo } from "@/components/shell/undo";

/** D-250: "Accept and approve", one press for a change to an approved answer. */
export type AcceptApprove = (input: { change_id: string; seen_version?: number }) => Promise<{ ok: boolean; message: string; touched?: TouchedEntry[]; facts?: TouchedFact[] }>;

export type Decide = (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number; resolve?: boolean }) => Promise<{ ok: boolean; message: string; touched?: TouchedEntry[]; facts?: TouchedFact[] }>;
/** D-422: redo a rewrite whose answer changed since, on its latest words; the new proposal waits for the person. */
export type Redo = (change_id: string) => Promise<unknown>;

/** What a Redo press says: the new rewrite waits to be read, or why none was proposed. */
export function redoSaid(r: unknown): { ok: boolean; message: string } {
  const res = r as { ok?: boolean; message?: string; proposed?: unknown; left?: { why?: string } } | null;
  if (res?.proposed) return { ok: true, message: "Redone on the latest words. Read the new rewrite, then accept or reject it." };
  if (res?.left?.why) return { ok: false, message: res.left.why };
  return { ok: false, message: res?.message ?? "Nothing was redone. Try again in a minute." };
}

/** Who a press records as, beside a Redo; the panel and the changes page say whose name it carries. */
const RecordsAs = createContext<string | null>(null);
export function RecordsAsProvider({ name, children }: { name: string | null | undefined; children: ReactNode }) {
  return <RecordsAs value={name ?? null}>{children}</RecordsAs>;
}

/** Writer view W2: where an accepted answer change lives in the library. */
export type Place = (change_id: string, content_item_id: string, home: ChangeHome) => Promise<{ ok: boolean; message: string }>;
export type PlaceFact = (change_id: string, fact_id: string, home: FactHome) => Promise<{ ok: boolean; message: string }>;
/** What an accepted change touched: library entries, and registry facts it gave a new figure. */
type Placed = { entries: TouchedEntry[]; facts: TouchedFact[] };

/**
 * The document's words against the exported version: added words green, removed words struck. The
 * light marks read as bold and italic, not asterisks, and a word swapped for another keeps a hair of
 * space between the struck and the new (D-277).
 */
export function Diff({ parts, leadIn, underlineAdded = false }: { parts: DiffPart[]; leadIn?: string | null; /** Added words underlined too, so colour is not the only sign (D-430). */ underlineAdded?: boolean }) {
  const marked = markedParts(parts);
  const look = (p: MarkedPart) => cn(p.bold && "font-semibold", p.italic && "italic");
  return (
    <p className="font-reading text-reading leading-6 whitespace-pre-wrap text-pretty">
      {leadIn && <span className="text-muted-foreground">{leadIn} </span>}
      {marked.map((p, i) =>
        p.kind === "add" ? (
          <ins key={i} className={cn("rounded-bar bg-diff-add text-foreground", underlineAdded ? "underline decoration-foreground/60 decoration-[1.5px] underline-offset-2" : "no-underline", marked[i - 1]?.kind === "del" && "ml-0.5", look(p))}>
            {p.text}
          </ins>
        ) : p.kind === "del" ? (
          <del key={i} className={cn("rounded-bar bg-diff-del text-foreground line-through decoration-foreground/60 decoration-[1.5px]", look(p))}>
            {p.text}
          </del>
        ) : (
          <span key={i} className={look(p) || undefined}>
            {p.text}
          </span>
        ),
      )}
    </p>
  );
}

const noun = (r: ChangeRow) => (r.target_type === "content_item" ? "entry" : r.target_type === "proposal_field" ? "line" : "answer");
/** The row's name: an answer's label and question, a proposal line's "Proposal · Executive summary" (D-277), an entry's title. */
const titleOf = (r: ChangeRow) => `${r.target_type !== "content_item" ? `${r.label} · ` : ""}${r.question}`;

const wordsIn = (parts: DiffPart[], kind: DiffPart["kind"]) => parts.filter((p) => p.kind === kind).reduce((n, p) => n + (p.text.match(/\S+/g)?.length ?? 0), 0);

/** A compact row's state, in a few words: what it would change, or how it was decided. */
function stateOf(row: ChangeRow): string {
  if (row.decision === "accepted") return "Accepted";
  if (row.decision === "rejected") return "Rejected";
  if (row.blocked.length || row.heading_problem) return "Cannot accept without changes";
  if (row.current_text !== null) return `The ${noun(row)} moved on`;
  return `+${wordsIn(row.parts, "add")} −${wordsIn(row.parts, "del")} words`;
}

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
          { label: "Update the entry", run: () => place(changeId, e.content_item_id, "update") },
        ],
      }))
    : [];
  const facts: Home[] = placeFact
    ? placed.facts.map((f) => ({
        key: `fact:${f.fact_id}`,
        name: (
          // The registry's fact row: the fact's name, its new figure, and the old one quietly after.
          <span className="flex flex-wrap items-baseline gap-x-2 text-table">
            <span className="font-semibold">{f.label}</span>
            <span className="tabular-nums">{f.now}</span>
            <span className="text-meta text-muted-foreground tabular-nums">was {f.was}</span>
          </span>
        ),
        note: f.update === "kb" ? "This fact comes from the registry file, so a new value goes in there." : undefined,
        choices: [
          { label: "Keep for this RFP", run: () => placeFact(changeId, f.fact_id, "keep") },
          ...(f.line_of_business ? [{ label: `Add a scoped fact for ${lobLabel(f.line_of_business)}`, run: () => placeFact(changeId, f.fact_id, "scoped") }] : []),
          ...(f.update === "kb" ? [] : [{ label: "Update the fact", run: () => placeFact(changeId, f.fact_id, "update") }]),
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

/**
 * D-422. An AI rewrite whose answer was saved again after it was proposed: accepting it would put the older words
 * back, so it is redone on the latest words as a new proposal. The box shows the answer's words now, in full; what
 * was proposed stays behind a link.
 */
/** D-422: what to do instead of Redo, one sentence a line, with the page it names as a link. */
function NoRedo({ said, href }: { said: string; href: string }) {
  return (
    <div className="flex flex-col text-table text-pretty text-muted-foreground">
      {said.split(/(?<=\.) /).map((line) => {
        const at = line.indexOf(ANSWERS_PAGE);
        return (
          <p key={line}>
            {at === -1 ? (
              line
            ) : (
              <>
                {line.slice(0, at)}
                <Link href={href} className={LINK_INLINE}>
                  {ANSWERS_PAGE}
                </Link>
                {line.slice(at + ANSWERS_PAGE.length)}
              </>
            )}
          </p>
        );
      })}
    </div>
  );
}

/** What a card says while its press waits with Undo (D-204), by what was pressed. */
const HELD_LINE: Record<"accepted" | "rejected" | "resolve" | "letter", (threads: number) => string> = {
  accepted: () => "Accepting. Undo keeps the answer as it is.",
  rejected: () => "Rejecting. Undo keeps the change waiting.",
  resolve: (n) => `Accepting, and resolving ${n === 1 ? "the comment on these words" : `${n} comments on these words`}. Undo takes back both.`,
  letter: () => "Using these words as the letter body. Undo keeps the letter as it was.",
};

function RedoBox({ row, redo, reject, rejecting, busy, onDecide }: { row: ChangeRow; redo: Redo; reject: () => void; rejecting: boolean; busy: boolean; onDecide: (id: string, run: () => Promise<void>) => void }) {
  const recordsAs = useContext(RecordsAs);
  const [proposed, setProposed] = useState(false);
  const [redoing, setRedoing] = useState(false);
  const go = () => {
    setRedoing(true);
    onDecide(row.change_id, async () => {
      const r = redoSaid(await redo(row.change_id));
      setRedoing(false);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1 rounded-sm border border-gov-unverified-border bg-gov-unverified-bg px-3 py-2 text-table text-pretty">
        <p className="font-semibold">The answer has changed since this was proposed.</p>
        <p className="text-muted-foreground">Its words now:</p>
        {row.current_text !== null && <RichBlocks text={row.current_text} blockClassName="mb-2 last:mb-0" />}
        <p className="text-meta text-tertiary tabular-nums">
          Proposed on version {row.base_version} · now version {row.current_version}
        </p>
      </div>
      <button type="button" aria-expanded={proposed} onClick={() => setProposed((v) => !v)} className={cn("w-fit text-left text-table", LINK_ALONE)}>
        See what was proposed
      </button>
      {proposed && <Diff parts={row.parts} leadIn={row.lead_in} />}
      {row.no_redo && <NoRedo said={row.no_redo} href={row.href} />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {!row.no_redo && (
          <Button size="sm" disabled={busy && !redoing} pending={busy && redoing} onClick={go}>
            Redo on the latest words
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy && !rejecting} pending={rejecting} onClick={reject}>
          {!rejecting && <X aria-hidden className="size-3.5" />}
          Reject
        </Button>
        {recordsAs && <span className="text-meta text-muted-foreground">Records as {recordsAs}</span>}
      </div>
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
  compact,
  resolves,
  acceptApprove,
  redo,
  inline,
  lead,
  children,
}: {
  row: ChangeRow;
  /** Upload-to-draft P3: on Draft's focus card, Accept is the card's one dark button. */
  lead?: boolean;
  /** On its own answer's row (Draft's document): the row names the question, so the card does not. */
  inline?: boolean;
  decide: Decide;
  acceptApprove?: AcceptApprove;
  redo?: Redo;
  onPlaced: (placed: Placed) => void;
  busy: boolean;
  locked: boolean;
  onDecide: (id: string, run: () => Promise<void>) => void;
  editing: boolean;
  setEditing: (on: boolean) => void;
  /** One line until opened: the table layout, for a turn that proposed several changes. */
  compact?: boolean;
  resolves?: boolean;
  children?: ReactNode;
}) {
  const canWrite = useCanWrite();
  // The decision pressed, so its button alone shows the Spinner (Accept all shows its own).
  const [chose, setChose] = useState<"accepted" | "rejected" | "approved" | null>(null);
  const [open, setOpen] = useState(false);
  // The person can change the proposal in the preview before it is saved.
  const [text, setText] = useState(row.editable);
  const on = (d: "accepted" | "rejected" | "approved") => busy && chose === d;
  // D-204: a press that waits with Undo writes nothing while the toast offers Undo; the card says what waits.
  const { hold } = useUndo();
  const heldKey = `change:${row.change_id}`;
  const held = useHeld(heldKey);
  const [heldAs, setHeldAs] = useState<"accepted" | "rejected" | "resolve" | "letter">("accepted");
  // D-522: Accept and Reject wait UNDO_MS before they are written, as Accept and resolve does (D-100, D-204): Undo cancels the write.
  const act = (decision: "accepted" | "rejected") => {
    const edited = decision === "accepted" && editing ? { edited_text: text } : {};
    setHeldAs(decision);
    hold({
      key: heldKey,
      // Design: the toast names the act, so Undo is clear; the row itself says which question waits.
      message: decision === "accepted" ? "Change accepted" : "Change rejected",
      commit: async () => {
        const r = await decide({ change_id: row.change_id, decision, seen_version: row.current_version, ...edited });
        if (r.ok) {
          setEditing(false);
          if (r.touched?.length || r.facts?.length) onPlaced({ entries: r.touched ?? [], facts: r.facts ?? [] });
        }
        return r;
      },
    });
  };
  // D-250: accepts, waits while the checks read the new words, then approves them where Approve would.
  const acceptAndApprove = () => {
    if (!acceptApprove) return;
    setChose("approved");
    onDecide(row.change_id, async () => {
      const r = await acceptApprove({ change_id: row.change_id, seen_version: row.current_version });
      if (r.ok) {
        if (r.touched?.length || r.facts?.length) onPlaced({ entries: r.touched ?? [], facts: r.facts ?? [] });
        toast(r.message);
      } else toast.error(r.message);
    });
  };
  const one = row.threads === 1;
  // D-204: "Accept and resolve" is one press and one Undo.
  const acceptAndResolve = () => {
    setHeldAs("resolve");
    hold({
      key: heldKey,
      message: `Accepted ${row.label} and resolved ${one ? "the comment on its words" : `${row.threads} comments`}`,
      commit: async () => {
        const r = await decide({ change_id: row.change_id, decision: "accepted", seen_version: row.current_version, resolve: true });
        if (r.ok && (r.touched?.length || r.facts?.length)) onPlaced({ entries: r.touched ?? [], facts: r.facts ?? [] });
        return r;
      },
    });
  };
  // D-414: the letter typed outside its box replaces the whole body, so its press waits with Undo before anything is written.
  const takeAsLetter = () => {
    setHeldAs("letter");
    hold({
      key: heldKey,
      message: "Used as the letter body",
      commit: () => decide({ change_id: row.change_id, decision: "accepted", seen_version: row.current_version }),
    });
  };
  const line = row.target_type === "proposal_field";
  const from = line ? "the downloaded copy" : row.base_version ? `version ${row.base_version}` : "a blank answer";
  const meta =
    row.source === "word"
      ? `Edited from ${from}${row.authors.length > 0 ? ` · tracked by ${row.authors.join(", ")}` : ""}`
      : row.base_version && !(redo && row.redo)
        ? `Proposed on ${from}`
        : // D-422: a row to redo names its versions once, in the box's small history line.
          null;
  const title = titleOf(row);
  // A compact row opens to read; one being edited, or deciding, stays open.
  const shut = compact && !open && !editing && !busy;
  return (
    <li className={cn("flex flex-col gap-2 border-t border-border first:border-t-0", compact ? "py-2.5" : inline ? "py-2 first:pt-0" : "py-4")}>
      {compact && (
        <button type="button" aria-expanded={!shut} onClick={() => setOpen((o) => !o)} className="flex w-full min-w-0 items-baseline gap-2 rounded-xs text-left hover:text-foreground focus-visible:focus-ring">
          <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 self-center text-tertiary transition-transform", !shut && "rotate-90")} />
          <span className="min-w-0 flex-1 truncate text-table font-semibold">{title}</span>
          <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{stateOf(row)}</span>
        </button>
      )}
      {!shut && (
        <>
      {(!inline || meta) && <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {!inline && <Link href={row.href} className="min-w-0 rounded-xs text-table font-semibold hover:underline focus-visible:focus-ring">
          {title}
        </Link>}
        {meta && <span className="text-meta text-muted-foreground">{meta}</span>}
      </div>}
      {row.marked && <p className="text-meta text-pretty text-tertiary">Proposed in a conversation that read text from outside TSI. Read it closely before accepting.</p>}
      {row.reason && <p className="text-table text-pretty text-muted-foreground">{row.reason}</p>}
      {row.over && row.decision === "pending" && <p className="text-table text-pretty font-semibold">Longer than the Letter box holds: only the first {row.over.toLocaleString()} characters are kept. Edit it to fit before you choose.</p>}
      {row.redo && row.decision === "pending" && canWrite && redo ? (
        <RedoBox row={row} redo={redo} reject={() => act("rejected")} rejecting={on("rejected")} busy={busy || locked} onDecide={onDecide} />
      ) : (
      <>
      {editing ? (
        <Textarea aria-label={`Your version of ${line ? row.question : row.label}`} value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(14, Math.max(4, text.split("\n").length + 2))} className="font-reading text-reading leading-6" autoFocus />
      ) : (
        <Diff parts={row.parts} leadIn={row.lead_in} />
      )}
      {resolves && row.threads > 0 && row.decision === "pending" && <p className="text-meta text-muted-foreground">{one ? "1 open comment" : `${row.threads} open comments`} on these words</p>}
      {row.current_text !== null && (
        <div className="rounded-sm border border-gov-unverified-border bg-gov-unverified-bg px-3 py-2 text-table text-pretty">
          {line ? (
            <>
              <p className="font-semibold">The {noun(row)} changed on Draft › Proposal after this copy was downloaded.</p>
              <p className="text-muted-foreground">Accepting saves these words in its place. Its words now:</p>
            </>
          ) : (
            <>
              <p className="font-semibold">The {noun(row)} moved on to version {row.current_version} after this was proposed.</p>
              <p className="text-muted-foreground">Accepting saves these words on top as the next version; version {row.current_version} stays in the history. Its words now:</p>
            </>
          )}
          <div className="mt-1">
            {row.lead_in ? (
              <p>
                <span className="text-muted-foreground">{row.lead_in}</span> {row.current_text}
              </p>
            ) : (
              <RichBlocks text={row.current_text} blockClassName="mb-2 last:mb-0" />
            )}
          </div>
        </div>
      )}
      {row.blocked.length > 0 && row.decision === "pending" && (
        <div className="rounded-sm border border-gov-blocked/30 bg-gov-blocked/10 px-3 py-2 text-table text-pretty">
          <p className="font-semibold text-gov-blocked">
            {`This change adds ${row.blocked.length === 1 ? "a claim" : "claims"} TSI cannot make: ${row.blocked.map((c) => `“${c}”`).join(", ")}.`}
          </p>
          <p className="text-muted-foreground">Edit {row.blocked.length === 1 ? "it" : "them"} out before accepting, or reject the change. Accept all leaves it.</p>
        </div>
      )}
      {/* D-425: said once, in the row; Accept stays live, and the edit box is where the word is changed. */}
      {row.heading_problem && row.decision === "pending" && <FormError quiet>{row.heading_problem}</FormError>}
      {row.decision === "pending" && !canWrite ? (
        // A viewer reads the proposal; deciding it is a writer's.
        <p className="text-table text-muted-foreground">Waiting for a writer to accept or reject it.</p>
      ) : row.decision === "pending" && held ? (
        // The buttons' height, so the card doesn't jump while Undo is offered.
        <p className="flex min-h-8 items-center text-table text-muted-foreground">{HELD_LINE[heldAs](row.threads)}</p>
      ) : row.decision === "pending" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={lead ? "default" : "outline"} disabled={locked || (busy && !on("accepted")) || (editing && !text.trim()) || (!editing && row.blocked.length > 0)} pending={on("accepted")} onClick={() => (row.outside && !editing ? takeAsLetter() : act("accepted"))}>
            {!on("accepted") && <Check aria-hidden className="size-3.5" />}
            {editing ? "Accept with my edits" : row.outside ? "Use as the letter body" : "Accept"}
          </Button>
          {/* D-250: only on a change to approved words, so they aren't approved twice; the edit box offers plain Accept. */}
          {acceptApprove && row.approved && !editing && (
            <Button size="sm" variant="outline" disabled={locked || (busy && !on("approved")) || row.blocked.length > 0} pending={on("approved")} onClick={acceptAndApprove}>
              {!on("approved") && <CheckCheck aria-hidden className="size-3.5" />}
              Accept and approve
            </Button>
          )}
          {/* Shown only when the change rewrites words an open thread is on; the edit box reads its own words, so it offers plain Accept. */}
          {resolves && row.threads > 0 && !editing && (
            <Button size="sm" variant="outline" disabled={locked || busy || row.blocked.length > 0} onClick={acceptAndResolve}>
              <Check aria-hidden className="size-3.5" />
              Accept and resolve
            </Button>
          )}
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
      </>
      )}
        </>
      )}
      {children}
    </li>
  );
}

/**
 * D-178. The one review for proposed changes, whatever proposed them: an uploaded document, the
 * drafting notes, the consistency pass, chat. One per answer or entry, each accepted, edited
 * first, or rejected on its own; accepting saves the next version under the person who accepted.
 *
 * `layout="table"` draws each change as one line that opens to read (Ask's panel, for a turn that
 * proposed several). What Accept all couldn't accept is listed once it finishes, with why.
 */
/** Rows beside the words' that Accept all accepts too: how many wait, and the run that accepts them. */
export interface AlsoAccept {
  count: number;
  run: () => Promise<{ accepted: number; refused: Array<{ change_id: string; title: string; why: string }> }>;
}

/** `framed`: the list draws its own bordered box; false where it already sits in a card (D-206: no card in a card). */
export function ChangesReview({
  rows,
  decide,
  place,
  placeFact,
  layout = "list",
  framed = true,
  resolves = false,
  also,
  acceptApprove,
  redo,
  inline = false,
  lead = false,
}: {
  rows: ChangeRow[];
  /** Upload-to-draft P3: the first change's Accept is the dark button of Draft's focus card. */
  lead?: boolean;
  /** Lite Draft page: one answer's waiting changes on its own row, with no frame, count line or title (the row says them). */
  inline?: boolean;
  decide: Decide;
  /** D-422: offered, in place of Accept, on an AI rewrite whose answer changed since. */
  redo?: Redo;
  /** D-250: offered on each change to an approved answer. */
  acceptApprove?: AcceptApprove;
  place?: Place;
  placeFact?: PlaceFact;
  layout?: "list" | "table";
  framed?: boolean;
  /** D-204: `decide` takes `resolve`, so a change on words an open thread is on offers "Accept and resolve". */
  resolves?: boolean;
  /** D-233: more rows on the page that Accept all takes too (the pictures from Word), and how to accept them. */
  also?: AlsoAccept;
}) {
  const router = useRouter();
  const canWrite = useCanWrite();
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
  // What the last Accept all left, and why: a change whose answer moved on meanwhile refuses on its own.
  const [notAccepted, setNotAccepted] = useState<Array<{ change_id: string; title: string; why: string }>>([]);
  const homesOf = (id: string) => homes.find((h) => h.change_id === id);
  const shown = new Set(rows.map((r) => r.change_id));
  const gone = homes.filter((h) => !shown.has(h.change_id));
  const choice = (change_id: string, placed: Placed) => {
    const list = homesFor(change_id, placed, place, placeFact);
    return list.length ? <ChangeHomes homes={list} lead={leadFor(placed)} /> : null;
  };
  const open = rows.filter((r) => r.decision === "pending");
  // A change whose answer moved on since is read on its own, and one that adds a blocked claim (D-086) is never kept: Accept all leaves both.
  // D-414: a letter typed outside its box in Word is a person's choice, one at a time.
  const ready = open.filter((r) => r.current_text === null && r.blocked.length === 0 && !r.outside && !r.redo);
  const redone = open.filter((r) => r.redo).length;
  const movedOn = open.filter((r) => r.current_text !== null && !r.redo).length;
  const blockedCount = open.filter((r) => r.blocked.length > 0).length;
  const outsideCount = open.filter((r) => r.outside).length;
  const left = [
    movedOn ? `the ${movedOn} that moved on since; read ${movedOn === 1 ? "it" : "each"} first` : null,
    redone ? `the ${redone} whose answer changed since` : null,
    blockedCount ? `the ${blockedCount} that would add a claim TSI cannot make; edit ${blockedCount === 1 ? "it" : "each"} out or reject ${blockedCount === 1 ? "it" : "them"}` : null,
    outsideCount ? "the letter typed outside the Letter box; choose it yourself" : null,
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
    setNotAccepted([]);
    start(async () => {
      let saved = 0;
      let kept = 0;
      const refused: typeof notAccepted = [];
      for (const r of ready) {
        const res = await decide({ change_id: r.change_id, decision: "accepted", seen_version: r.current_version });
        if (!res.ok) {
          refused.push({ change_id: r.change_id, title: titleOf(r), why: res.message });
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
      if (also?.count) {
        const more = await also.run();
        saved += more.accepted;
        refused.push(...more.refused);
      }
      if (saved) toast(`${saved} ${saved === 1 ? "change" : "changes"} accepted and saved as new versions.${kept ? ` ${kept} changed ${kept === 1 ? "figure is" : "figures are"} kept for this RFP alone; Facts lists ${kept === 1 ? "it" : "them"} under values for one RFP.` : ""}`);
      setNotAccepted(refused);
      setBusy(null);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {!inline && <div className="flex flex-wrap items-center gap-3">
        {canWrite && ready.length + (also?.count ?? 0) > 1 && (
          <Button disabled={(pending && busy !== "all") || editing.size > 0} pending={pending && busy === "all"} onClick={acceptAll}>
            Accept all {ready.length + (also?.count ?? 0)}
          </Button>
        )}
        {canWrite && ready.length + (also?.count ?? 0) > 1 && editing.size > 0 && <span className="text-table text-muted-foreground">Finish or discard your edit first.</span>}
        <span className="text-table text-muted-foreground">
          {open.length === 0 ? "Every change has been decided." : `${open.length} of ${rows.length} still to decide.${left.length ? ` Accept all leaves ${left.join(", and ")}.` : ""}`}
        </span>
      </div>}
      {notAccepted.length > 0 && (
        <div role="status" className="flex flex-col gap-1 rounded-sm border border-gov-unverified-border bg-gov-unverified-bg px-3 py-2 text-table text-pretty">
          <p className="font-semibold">{notAccepted.length === 1 ? "1 change was not accepted" : `${notAccepted.length} changes were not accepted`}. Each still waits below.</p>
          <ul className="flex flex-col gap-0.5">
            {notAccepted.map((n) => (
              <li key={n.change_id}>
                {n.title}: <span className="text-muted-foreground">{n.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {gone.map((h) => (
        <div key={h.change_id} className="flex flex-col gap-1">
          <p className="text-table text-muted-foreground">Accepted: {h.title}</p>
          {choice(h.change_id, h.placed)}
        </div>
      ))}
      {rows.length > 0 && (
        <Framed on={framed && !inline}>
        <ul className={cn(framed && !inline && "px-4")}>
          {rows.map((row, i) => (
            <ChangeCard
              key={row.change_id}
              row={row}
              decide={decide}
              onPlaced={(placed) => setHomes((prev) => [...prev.filter((h) => h.change_id !== row.change_id), { change_id: row.change_id, title: titleOf(row), placed }])}
              busy={pending && busy === row.change_id}
              locked={pending && busy === "all"}
              onDecide={onDecide}
              editing={editing.has(row.change_id)}
              setEditing={edit(row.change_id)}
              compact={layout === "table"}
              resolves={resolves}
              acceptApprove={acceptApprove}
              redo={redo}
              inline={inline}
              lead={lead && i === 0}
            >
              {homesOf(row.change_id) && choice(row.change_id, homesOf(row.change_id)!.placed)}
            </ChangeCard>
          ))}
        </ul>
        </Framed>
      )}
    </div>
  );
}

/** On a page of its own, the list sits in a card (D-206); inside another card (an entry's Proposed changes) it doesn't. */
function Framed({ on, children }: { on: boolean; children: React.ReactNode }) {
  return on ? <Card as="div">{children}</Card> : <>{children}</>;
}
