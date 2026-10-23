"use client";

import { Check, ChevronRight, Circle, Minus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/**
 * D-269. What the RFP asks a part of the proposal (the letter, the executive summary) to say, beside
 * the boxes it is written in, so a rewrite can't drop one unseen. Each ask is a short line Signet
 * split from the RFP's own words, which sit closed under the list.
 *
 * Signet's check is a read, never a fact: it says what "looks covered", only for asks about content.
 * Commitments (accepting the terms) and asks about style (who reads it, its length) are never ticked
 * by Signet. A person can say an ask is "Done in Word", a state of its own with their name and Undo.
 * Opening the page never spends: the check runs only when a person presses Check now, charged to them.
 * Advisory everywhere: it never blocks.
 */

export type AskKind = "content" | "commitment" | "style";
export type AskState = "covered" | "missing" | "unchecked" | "done" | "confirmed";

export interface RfpAsk {
  id: string;
  /** The ask in a few words: "Understanding of the RFI's major objectives". */
  words: string;
  kind: AskKind;
  state: AskState;
  /** For "done" and "confirmed": the person who said so. */
  by?: string;
}

export interface RfpAsksView {
  asks: RfpAsk[];
  /** Signet has read the RFP's asks for its words as they are now; before that the list is empty. */
  read: boolean;
  /** The RFP's own words, by sentence, with whether a sentence gives this part an ask. */
  from: { requirement_id: string; label: string | null; title: string | null; sentences: { text: string; mine: boolean }[] }[];
  /** When the saved words were last checked; null before the first check. */
  checked_at: string | null;
  /** The saved words changed since that check. */
  stale: boolean;
  running: boolean;
  failed: string | null;
}

const PART = { letter: "letter", summary: "summary" } as const;

function time(at: string) {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" });
}

type Result = { ok: boolean; message: string; event_id?: string };

/** The page's acts on the panel; absent for someone who only reads. */
export interface RfpAsksActs {
  check: (rfp_id: string, part: string) => Promise<Result>;
  /** A person's word on one ask. Never Signet's, never Ask's. */
  mark: (rfp_id: string, part: string, ask_id: string, kind: "done_in_word" | "confirmed" | "cleared") => Promise<Result>;
  edit: (rfp_id: string, part: string, lines: { id: string | null; words: string }[]) => Promise<Result>;
  undoEdit: (rfp_id: string, event_id: string) => Promise<Result>;
}

const REFRESH_MS = 3_000;

export function RfpAsks({ view, part, rfpId, acts }: { view: RfpAsksView; part: "letter" | "summary"; rfpId: string; acts?: RfpAsksActs }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [said, setSaid] = useState<{ ok: boolean; message: string; undo?: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{ id: string | null; key: string; words: string }[]>([]);
  // While Signet checks, the page reads again every few seconds; the check is a background run.
  useEffect(() => {
    if (!view.running) return;
    const t = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(t);
  }, [view.running, router]);
  const run = (work: () => Promise<Result>, after?: (r: Result) => void, quiet = false) =>
    start(async () => {
      let r: Result;
      try {
        r = await work();
      } catch {
        r = { ok: false, message: "Check your connection and try again." };
      }
      // A mark shows on its own row, so only a failure needs a line; a check or a list edit says what it did.
      setSaid(r.ok ? (r.message && !quiet ? { ok: true, message: r.message } : null) : { ok: false, message: r.message });
      after?.(r);
      if (r.ok) router.refresh();
    });
  // The spinner in the header says it is checking, and the result replaces it.
  const check = acts && (() => run(() => acts.check(rfpId, part), undefined, true));
  const markDone = acts && ((id: string, done: boolean) => run(() => acts.mark(rfpId, part, id, done ? "done_in_word" : "cleared"), undefined, true));
  const confirm = acts && ((id: string, yes: boolean) => run(() => acts.mark(rfpId, part, id, yes ? "confirmed" : "cleared"), undefined, true));
  const editable = !!acts && view.read;
  const startEditing = () => {
    setDraft(view.asks.filter((a) => a.kind !== "style").map((a) => ({ id: a.id, key: a.id, words: a.words })));
    setSaid(null);
    setEditing(true);
  };
  const saveList = () =>
    run(
      () => acts!.edit(rfpId, part, draft.map((d) => ({ id: d.id, words: d.words }))),
      (r) => {
        if (!r.ok) return;
        setEditing(false);
        if (r.event_id) setSaid({ ok: true, message: r.message, undo: r.event_id });
      },
    );
  const undoList = (event_id: string) => run(() => acts!.undoEdit(rfpId, event_id));
  const ticked = view.asks.filter((a) => a.kind !== "style");
  const style = view.asks.filter((a) => a.kind === "style");
  const covered = ticked.filter((a) => a.state === "covered");
  const done = ticked.filter((a) => a.state === "done");
  const confirmed = ticked.filter((a) => a.state === "confirmed");
  const open = ticked.filter((a) => a.state === "missing" || a.state === "unchecked");
  const checked = view.checked_at !== null;
  const where = PART[part];

  // Only what Signet read is "Signet's read"; a person's word is counted apart from it.
  const counts = [
    covered.length > 0 && `Signet's read: ${covered.length === ticked.length ? `all ${covered.length}` : covered.length} look covered by the ${part}`,
    done.length > 0 && `${done.length} done in Word`,
    confirmed.length > 0 && `${confirmed.length} confirmed by a person`,
  ]
    .filter(Boolean)
    .join(", ");

  const status = view.running ? (
    <span role="status" className="inline-flex items-center gap-1.5 text-activity">
      <Spinner className="size-3.5" /> Checking the saved {where}…
    </span>
  ) : checked ? (
    <span>
      {counts || "Signet's read"}
      {view.stale ? ` · the ${where} changed since ${time(view.checked_at!)}` : ` · ${time(view.checked_at!)}`}
    </span>
  ) : (
    <span>Not checked yet</span>
  );

  const press = check && !view.running && (
    <button type="button" className={LINK_ALONE} disabled={pending} onClick={check}>
      Check now
    </button>
  );

  const message = said && (
    said.ok ? (
      <p role="status" className="text-meta text-pretty text-muted-foreground">
        {said.message}{" "}
        {said.undo && (
          <button type="button" className={LINK_ALONE} disabled={pending} onClick={() => undoList(said.undo!)}>
            Undo
          </button>
        )}
      </p>
    ) : (
      <FormError>{said.message}</FormError>
    )
  );

  const quote = view.from[0] && (
    <details className="group/from min-w-0 text-meta text-muted-foreground">
      <summary className="flex w-fit cursor-pointer items-baseline gap-1 rounded-xs outline-none select-none focus-visible:focus-ring">
        <ChevronRight aria-hidden className="size-3 shrink-0 translate-y-0.5 text-tertiary transition-transform group-open/from:rotate-90" />
        <span className="font-semibold text-tertiary">
          From the RFP{view.from[0].label ? `, §${view.from[0].label}` : ""}
          {view.from[0].title ? ` · ${view.from[0].title}` : ""}
        </span>
      </summary>
      <div className="mt-1.5 flex flex-col gap-2 pl-4">
        {view.from.map((r) => (
          <div key={r.requirement_id} className="flex flex-col gap-1">
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-semibold text-tertiary">
                {r.label ? `§${r.label}` : "The RFP"}
                {r.title ? ` · ${r.title}` : ""}
              </span>
              <a href={`/rfps/${rfpId}/requirements?req=${encodeURIComponent(r.requirement_id)}`} className={LINK_ALONE}>
                Open in Requirements
              </a>
            </p>
            <p className="text-pretty">
              {r.sentences.map((s, i) => (
                <span key={i} className={s.mine ? "text-foreground" : "text-tertiary"}>
                  {s.text}{" "}
                </span>
              ))}
            </p>
          </div>
        ))}
      </div>
    </details>
  );

  const header = (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h3 className="text-table font-semibold">What the RFP asks for</h3>
      {!editing && (
        <p className="flex flex-wrap items-baseline gap-x-3 text-meta text-muted-foreground">
          {status}
          {press}
          {editable && !view.running && (
            <button type="button" className={LINK_ALONE} onClick={startEditing}>
              Edit list
            </button>
          )}
        </p>
      )}
    </div>
  );

  // A person's corrections to Signet's split: the RFP's words stay; these lines are a reading aid.
  if (editing) {
    return (
      <section aria-label="What the RFP asks for" className="flex flex-col gap-3 border-l-2 border-border pl-4">
        {header}
        <ul className="flex flex-col gap-2">
          {draft.map((d, i) => (
            <li key={d.key} className="flex items-center gap-2">
              <Input
                aria-label={`Ask ${i + 1}`}
                value={d.words}
                maxLength={140}
                onChange={(e) => setDraft(draft.map((x) => (x.key === d.key ? { ...x, words: e.target.value } : x)))}
              />
              <Button type="button" variant="ghost" size="icon-sm" aria-label={d.words.trim() ? `Remove “${d.words}”` : `Remove ask ${i + 1}`} onClick={() => setDraft(draft.filter((x) => x.key !== d.key))}>
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" className={LINK_ALONE} onClick={() => setDraft([...draft, { id: null, key: `new-${Date.now()}`, words: "" }])}>
            Add an ask
          </button>
          <Button type="button" size="sm" variant="secondary" pending={pending} onClick={saveList}>
            Update list
          </Button>
          <button type="button" className={LINK_ALONE} onClick={() => setEditing(false)}>
            Cancel
          </button>
        </div>
        <p className="text-meta text-pretty text-muted-foreground">Your list replaces Signet&apos;s for this {where}. The RFP&apos;s own words below don&apos;t change. Undo is in the message after you save.</p>
        {message}
        {quote}
      </section>
    );
  }

  return (
    <section id={`proposal-${part}-asks`} aria-label="What the RFP asks for" className="flex scroll-mt-24 flex-col gap-2 border-l-2 border-border pl-4">
      {header}
      {!checked && !view.running && check && (
        <p className="-mt-1 text-meta text-pretty text-muted-foreground">
          {view.read ? `Check now reads the saved ${where} against each ask.` : `Check now reads what the RFP asks the ${where} for, then the saved ${where} against each ask.`} Charged to you.
        </p>
      )}
      {message}
      {/* A failure is an error, never a verdict (DESIGN.md Color), so it takes FormError's look. */}
      {view.failed && (
        <FormError>
          Signet&apos;s check didn&apos;t finish: {view.failed}
        </FormError>
      )}
      {open.length > 0 && (
        <ul className="flex flex-col">
          {open.map((a) => {
            // Only "Signet doesn't see this" gets the full-colour dash; not knowing yet is quiet.
            const flagged = a.state === "missing" && a.kind === "content";
            return (
              <li key={a.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-x-2 py-1 text-table">
                {flagged ? <Minus aria-hidden className="size-3.5 self-start translate-y-1 text-foreground" /> : <Circle aria-hidden className="size-2 self-start translate-x-0.5 translate-y-2 text-tertiary" />}
                <span className="flex min-w-0 flex-col">
                  <span className={cn("text-pretty", !flagged && a.kind !== "commitment" && "text-muted-foreground")}>{a.words}</span>
                  <span className="sr-only">: {a.kind === "commitment" ? "a person confirms this" : flagged ? "Signet doesn't see this" : "not checked yet"}</span>
                  {a.kind === "commitment" ? (
                    <span className="text-meta text-pretty text-muted-foreground">
                      A commitment, so a person confirms it; Signet doesn&apos;t tick these.{" "}
                      {confirm && (
                        <button type="button" className={LINK_ALONE} onClick={() => confirm(a.id, true)}>
                          I&apos;ve checked it
                        </button>
                      )}
                    </span>
                  ) : (
                    flagged && (
                      <span className="text-meta text-pretty text-muted-foreground">
                        Signet doesn&apos;t see this in the {where}. {part === "summary" ? "Add a line about it below" : "Add it to the letter"}, or{" "}
                        {markDone ? (
                          <button type="button" className={LINK_ALONE} onClick={() => markDone(a.id, true)}>
                            mark it done in Word
                          </button>
                        ) : (
                          "mark it done in Word"
                        )}
                        .
                      </span>
                    )
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {covered.length + done.length + confirmed.length > 0 && (
        <details className="group/met" open={open.length === 0 ? false : undefined}>
          <summary className="flex w-fit cursor-pointer items-baseline gap-1 rounded-xs text-meta text-muted-foreground outline-none select-none focus-visible:focus-ring">
            <ChevronRight aria-hidden className="size-3 shrink-0 translate-y-0.5 text-tertiary transition-transform group-open/met:rotate-90" />
            {[covered.length > 0 && `${covered.length} look covered by the ${part}`, done.length > 0 && `${done.length} done in Word`, confirmed.length > 0 && `${confirmed.length} confirmed by a person`].filter(Boolean).join(" · ")}
          </summary>
          <ul className="mt-1 flex flex-col">
            {[...covered, ...done, ...confirmed].map((a) => (
              <li key={a.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-x-2 py-1 text-table text-muted-foreground">
                <Check aria-hidden className="size-3.5 self-start translate-y-1 text-tertiary" />
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="text-pretty">{a.words}</span>
                  {a.state !== "covered" && <span className="text-meta">{a.state === "done" ? "Done in Word" : "Checked"}{a.by ? `, ${a.by}` : ""}</span>}
                  {((a.state === "done" && markDone) || (a.state === "confirmed" && confirm)) && (
                    <button type="button" className={cn(LINK_ALONE, "text-meta")} onClick={() => (a.state === "done" ? markDone!(a.id, false) : confirm!(a.id, false))}>
                      Undo
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {style.length > 0 && (
        <p className="text-meta text-pretty text-muted-foreground">
          <span className="font-semibold text-tertiary">Also asks:</span> {style.map((a) => a.words).join("; ")}.
        </p>
      )}
      {quote}
    </section>
  );
}
