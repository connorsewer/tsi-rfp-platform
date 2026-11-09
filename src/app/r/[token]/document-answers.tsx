"use client";

import { useRef, useState, useTransition } from "react";
import { Card } from "@/components/tsi/card";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { DocItem, DocRow, DocSection } from "@/lib/review/expert-document-view";
import { ownWords, VERDICT_LABEL, type VerdictWord } from "@/lib/review/verdict-words";
import { VerdictChoice } from "@/components/review-link/verdict-choice";
import { allChosen, GateChoices } from "@/components/review-link/gate-choices";
import { finishDocumentAction, saveDocumentAnswerAction } from "./actions";
import { DocumentFiles } from "./document-files";

type Save = "saved" | "saving" | "failed";

/** What the page hands the answers: plain data only. */
export interface DocumentAnswersProps {
  token: string;
  documentId: string;
  title: string;
  rfpName: string;
  personName: string;
  sender: { name: string; email: string | null };
  due: string | null;
  sections: DocSection[];
  confirm: DocItem | null;
  /** D-399: the files kept with the confirm item. */
  files: Array<{ id: string; name: string }>;
  answered: number;
  total: number;
  file: boolean;
  closed: { by: string; on: string } | null;
  finished: boolean;
  /** D-341: this browser may not answer here (a Signet person on someone else's link, or the page read inside Signet). */
  locked?: boolean;
}

const first = (name: string) => name.split(" ")[0];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * D-270. The expert's page for a document sent whole: its rows in the document's order, folded by its articles, each item
 * answered in place and saved as they go. One "All changes saved" in the strip; a chip only on an item whose save failed.
 * "I'm done, tell <sender>" tells the sender; answers can still change until the sender closes the review.
 */
export function DocumentAnswers(p: DocumentAnswersProps) {
  const sender = first(p.sender.name);
  const me = first(p.personName);
  const items = [...(p.confirm ? [p.confirm] : []), ...p.sections.flatMap((s) => s.rows.flatMap((r) => (r.type === "item" ? [r.item] : [])))];
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(items.map((i) => [i.sme_question_id, ownWords(i.answer, i.verdict)])));
  const [saved, setSaved] = useState<Record<string, string>>(() => Object.fromEntries(items.map((i) => [i.sme_question_id, ownWords(i.answer, i.verdict)])));
  // D-271: on a gate, the expert's own "We meet this" or "We cannot meet this as written".
  const [verdicts, setVerdicts] = useState<Record<string, VerdictWord | null>>(() => Object.fromEntries(items.map((i) => [i.sme_question_id, i.verdict])));
  const [savedVerdicts, setSavedVerdicts] = useState<Record<string, VerdictWord | null>>(() => Object.fromEntries(items.map((i) => [i.sme_question_id, i.verdict])));
  // D-402: on a one-choice gate, the choice the expert names for each list.
  const [picks, setPicks] = useState<Record<string, Record<string, string>>>(() => Object.fromEntries(items.map((i) => [i.sme_question_id, i.gate_choices ?? {}])));
  const [savedPicks, setSavedPicks] = useState<Record<string, Record<string, string>>>(() => Object.fromEntries(items.map((i) => [i.sme_question_id, i.gate_choices ?? {}])));
  const listsOf = (id: string) => items.find((i) => i.sme_question_id === id)?.choices ?? [];
  const [state, setState] = useState<Record<string, Save>>({});
  const [failure, setFailure] = useState<Record<string, string>>({});
  const [, start] = useTransition();
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [finishing, setFinishing] = useState(false);
  const [note, setNote] = useState("");
  const [thanks, setThanks] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [pendingFinish, startFinish] = useTransition();

  const readOnly = !!p.closed || !!p.locked;
  const gates = new Set(items.filter((i) => i.kind === "gate").map((i) => i.sme_question_id));
  // A gate is done with a verdict ("can't" with its line on why); a question with words.
  const done = (id: string) => {
    const text = (answers[id] ?? "").trim();
    if (!gates.has(id)) return !!text;
    return (verdicts[id] === "meets" && allChosen(listsOf(id), picks[id])) || ((verdicts[id] === "cannot" || verdicts[id] === "not_ours") && !!text);
  };
  const answeredNow = items.filter((i) => done(i.sme_question_id)).length;
  const openIds = items.filter((i) => i.open && !done(i.sme_question_id)).map((i) => i.sme_question_id);
  const failed = Object.entries(state).filter(([, s]) => s === "failed").map(([id]) => id);
  const saving = Object.values(state).some((s) => s === "saving");
  const nextItem = p.sections.flatMap((s) => s.rows).find((r): r is Extract<DocRow, { type: "item" }> => r.type === "item" && openIds.includes(r.item.sme_question_id));

  const save = (id: string, text: string, verdict = verdicts[id] ?? null, chosen = picks[id] ?? {}) => {
    if (readOnly) return;
    const gate = gates.has(id);
    // A gate waits for its verdict, a "can't" for its line on why and a "not ours" for who; nothing half-said is saved.
    if (gate ? !verdict || ((verdict === "cannot" || verdict === "not_ours") && !text.trim()) : !text.trim()) return;
    // D-402: a "We meet this" waits for a choice on every list, and says so.
    if (gate && verdict === "meets" && !allChosen(listsOf(id), chosen)) {
      setFailure((f) => ({ ...f, [id]: "Choose which one is true for TSI first." }));
      setState((s) => ({ ...s, [id]: "failed" }));
      return;
    }
    const was = savedPicks[id] ?? {};
    const sameChoice = Object.keys({ ...chosen, ...was }).every((k) => chosen?.[k] === was[k]);
    if (text.trim() === (saved[id] ?? "").trim() && (!gate || (verdict === savedVerdicts[id] && sameChoice))) return;
    setState((s) => ({ ...s, [id]: "saving" }));
    start(async () => {
      const r = await saveDocumentAnswerAction(p.token, p.documentId, id, text, gate ? verdict : undefined, gate && verdict === "meets" && listsOf(id).length ? chosen : undefined).catch(() => ({ ok: false, message: "It did not save. Check your connection, then try again." }));
      if (r.ok) {
        setSaved((s) => ({ ...s, [id]: text }));
        if (gate) setSavedVerdicts((s) => ({ ...s, [id]: verdict }));
        if (gate) setSavedPicks((s) => ({ ...s, [id]: chosen }));
        setState((s) => ({ ...s, [id]: "saved" }));
      } else {
        setFailure((f) => ({ ...f, [id]: r.message }));
        setState((s) => ({ ...s, [id]: "failed" }));
      }
    });
  };
  const change = (id: string, text: string) => {
    setAnswers((a) => ({ ...a, [id]: text }));
    clearTimeout(timers.current[id]);
    // A new pick clears this timer, so the verdict it saves with is still the one shown.
    timers.current[id] = setTimeout(() => save(id, text, verdicts[id] ?? null), 1200);
  };
  const pick = (id: string, verdict: VerdictWord) => {
    setVerdicts((v) => ({ ...v, [id]: verdict }));
    clearTimeout(timers.current[id]);
    save(id, answers[id] ?? "", verdict);
  };
  const choose = (id: string, gate_row: string, choice: string) => {
    const next = { ...(picks[id] ?? {}), [gate_row]: choice };
    setPicks((c) => ({ ...c, [id]: next }));
    clearTimeout(timers.current[id]);
    if (verdicts[id] === "meets") save(id, answers[id] ?? "", "meets", next);
    else setState((s) => (s[id] === "failed" ? { ...s, [id]: undefined as never } : s));
  };

  const finish = () => {
    setFinishError(null);
    startFinish(async () => {
      const r = await finishDocumentAction(p.token, p.documentId, note);
      if (!r.ok) return setFinishError(r.message);
      setFinishing(false);
      setThanks(true);
      window.scrollTo({ top: 0 });
    });
  };

  if (thanks) {
    return (
      <Card bodyClassName="flex flex-col gap-3 p-5">
        <h1 className="text-title-sm font-semibold">Thanks, {me}. {sender} has been told.</h1>
        <p className="text-body text-pretty text-muted-foreground">You can still change any answer here until {sender} closes the review.{p.sender.email ? ` Questions? ${p.sender.name}, ${p.sender.email}.` : ""}</p>
        <Button type="button" variant="outline" className="w-fit" onClick={() => setThanks(false)}>
          Back to your answers
        </Button>
      </Card>
    );
  }

  const doneButton = !readOnly && (
    <Button type="button" className="min-h-11 w-fit sm:min-h-9" onClick={() => (openIds.length ? setFinishing(true) : finish())} disabled={pendingFinish}>
      I am done, tell {sender}
    </Button>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* The strip stays on screen while the expert scrolls. */}
      {!readOnly && (
        <div className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-background/95 px-4 py-2 text-meta backdrop-blur sm:-mx-6 sm:px-6">
          <span className="font-semibold tabular-nums">
            {answeredNow} of {items.length}
          </span>
          {p.due && <span className="text-muted-foreground">Due {p.due}</span>}
          {nextItem && (
            <a href={`#item-${nextItem.item.sme_question_id}`} className={LINK_ALONE}>
              Next to answer: {nextItem.label ?? "the next one"} ›
            </a>
          )}
          <span aria-live="polite" className={cn("ml-auto", failed.length ? "font-semibold text-destructive" : "text-muted-foreground")}>
            {failed.length ? (
              <a href={`#item-${failed[0]}`} className={cn(LINK_INLINE, "rounded-xs")}>
                {plural(failed.length, "answer")} not saved. Go to it
              </a>
            ) : saving ? (
              "Saving…"
            ) : (
              "All changes saved"
            )}
          </span>
        </div>
      )}

      <header className="flex flex-col gap-2">
        {p.closed && (
          <p className="rounded-md border border-border bg-muted/50 px-3 py-2 text-table text-pretty">
            <b className="font-semibold">Closed by {p.closed.by} on {p.closed.on}.</b> This review is closed. Your answers are below to read.{p.sender.email ? ` To change one, ask ${p.sender.name}, ${p.sender.email}.` : ` To change one, ask ${p.sender.name}.`}
          </p>
        )}
        <p className="text-meta text-muted-foreground">
          {p.rfpName} · from {p.sender.name} at TSI
        </p>
        <h1 className="text-title font-semibold text-pretty">{p.title}</h1>
        <p className="text-body text-muted-foreground">
          {[p.due && `Due ${p.due}`, p.confirm ? "1 thing to answer" : plural(p.total, "thing") + " to answer"].filter(Boolean).join(" · ")}
        </p>
        {!readOnly && (
          <div className="flex flex-col gap-2 text-body text-pretty">
            <p>Hi {me},</p>
            <p>
              {p.confirm
                ? `Read the section below, then say whether TSI can meet everything in it, as written. If not, say which part and what it would take.`
                : `For each "Can TSI meet this?", choose "We meet this" or "We cannot meet this as written", and say why if not. For each question, type your answer.`}{" "}
              Your answers save as you go.
            </p>
            <p className="text-meta text-muted-foreground">
              Stuck on something? Ask {p.sender.name}
              {p.sender.email ? (
                <>
                  , <a href={`mailto:${p.sender.email}`} className={cn(LINK_INLINE, "rounded-xs")}>{p.sender.email}</a>
                </>
              ) : null}
              . No account needed, and nothing here goes to the buyer.
            </p>
          </div>
        )}
        {doneButton}
        {!readOnly && <p className="text-meta text-muted-foreground">Pressing it tells {sender}. You can still change answers until the review is closed.</p>}
        {p.file && (
          <a href={`/r/${p.token}/document/${p.documentId}`} target="_blank" rel="noopener noreferrer" className={cn(LINK_ALONE, "w-fit text-table")}>
            Open the document (PDF)
          </a>
        )}
      </header>

      {p.confirm && (
        <ItemCard
          item={p.confirm}
          label={null}
          ask="Can TSI meet everything in this section?"
          text={null}
          value={answers[p.confirm.sme_question_id] ?? ""}
          verdict={verdicts[p.confirm.sme_question_id] ?? null}
          onVerdict={(v) => pick(p.confirm!.sme_question_id, v)}
          picks={picks[p.confirm.sme_question_id] ?? {}}
          onChoose={(row, c) => choose(p.confirm!.sme_question_id, row, c)}
          name={me}
          state={state[p.confirm.sme_question_id]}
          failure={failure[p.confirm.sme_question_id]}
          readOnly={readOnly || !p.confirm.open}
          onChange={(t) => change(p.confirm!.sme_question_id, t)}
          onBlur={() => save(p.confirm!.sme_question_id, answers[p.confirm!.sme_question_id] ?? "")}
          placeholder="Type your answer"
          extra={<DocumentFiles token={p.token} documentId={p.documentId} files={p.files} readOnly={readOnly || !p.confirm.open} sender={sender} />}
        />
      )}

      <div className="flex flex-col gap-3">
        {p.sections.map((s, i) => {
          const open = s.rows.filter((r) => r.type === "item" && openIds.includes(r.item.sme_question_id)).length;
          const firstOpen = p.sections.findIndex((x) => x.rows.some((r) => r.type === "item" && openIds.includes(r.item.sme_question_id)));
          return (
            <Card key={s.id} as="div">
            <details open={i === (firstOpen === -1 ? 0 : firstOpen)} className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2 text-body [&::-webkit-details-marker]:hidden">
                <span aria-hidden className="text-muted-foreground transition-transform group-open:rotate-90">
                  ›
                </span>
                <span className="min-w-0 flex-1 font-semibold text-pretty">{s.title ?? "Start of the document"}</span>
                <span className="shrink-0 text-meta text-muted-foreground">{s.items === 0 ? "To read only" : open ? `${open} to answer` : "All answered"}</span>
              </summary>
              <ol className="flex flex-col divide-y divide-divider border-t border-border">
                {s.rows.map((r) => (
                  <li key={r.id} className="px-4 py-3">
                    {r.type === "item" ? (
                      <ItemCard
                        item={r.item}
                        label={r.label}
                        ask={r.item.kind === "gate" ? "Can TSI meet this?" : "Your answer"}
                        text={r.text}
                        value={answers[r.item.sme_question_id] ?? ""}
                        verdict={verdicts[r.item.sme_question_id] ?? null}
                        onVerdict={(v) => pick(r.item.sme_question_id, v)}
                        picks={picks[r.item.sme_question_id] ?? {}}
                        onChoose={(row, c) => choose(r.item.sme_question_id, row, c)}
                        name={me}
                        state={state[r.item.sme_question_id]}
                        failure={failure[r.item.sme_question_id]}
                        readOnly={readOnly || !r.item.open}
                        onChange={(t) => change(r.item.sme_question_id, t)}
                        onBlur={() => save(r.item.sme_question_id, answers[r.item.sme_question_id] ?? "")}
                        placeholder="Type your answer"
                        bare
                      />
                    ) : (
                      <Context label={r.label} text={r.text} heading={r.type === "section"} />
                    )}
                  </li>
                ))}
              </ol>
            </details>
            </Card>
          );
        })}
      </div>

      {!readOnly && (
        <section className="flex flex-col gap-2">
          <label htmlFor="doc-note" className="text-body font-semibold">
            Anything else for {sender}? <span className="font-normal text-muted-foreground">Optional</span>
          </label>
          <Textarea id="doc-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} />
          {finishing ? (
            <div role="alertdialog" aria-labelledby="still-open" className="flex flex-col gap-2 rounded-md border border-border bg-muted/50 p-3">
              <p id="still-open" className="text-body font-semibold">
                {plural(openIds.length, "item")} {openIds.length === 1 ? "is not" : "are not"} answered yet. Tell {sender} anyway?
              </p>
              <p className="text-meta text-pretty text-muted-foreground">{sender} sees which ones are still open. You can come back and answer them until {sender} closes the review.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" className="min-h-11 sm:min-h-9" onClick={() => setFinishing(false)}>
                  Keep working
                </Button>
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={pendingFinish} onClick={finish}>
                  Tell {sender} anyway
                </Button>
              </div>
            </div>
          ) : (
            doneButton
          )}
          {finishError && <FormError>{finishError}</FormError>}
        </section>
      )}
    </div>
  );
}

/** A row of the RFP to read: dimmed, folded to two lines until asked. */
function Context({ label, text, heading }: { label: string | null; text: string; heading: boolean }) {
  const [all, setAll] = useState(false);
  const long = text.length > 220;
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-meta text-tertiary">{[label, heading ? null : "From the RFP, to read"].filter(Boolean).join(" · ")}</p>
      <p className={cn("font-reading text-table text-pretty text-muted-foreground", heading && "font-semibold", long && !all && "line-clamp-2")}>{text}</p>
      {long && (
        <button type="button" className={cn(LINK_ALONE, "w-fit text-meta")} onClick={() => setAll((x) => !x)}>
          {all ? "Show less" : "Show the rest"}
        </button>
      )}
    </div>
  );
}

function ItemCard({
  item,
  label,
  ask,
  text,
  value,
  verdict,
  onVerdict,
  state,
  failure,
  readOnly,
  onChange,
  onBlur,
  placeholder,
  bare = false,
  extra,
  picks = {},
  onChoose,
  name = "",
}: {
  item: DocItem;
  label: string | null;
  ask: string;
  text: string | null;
  value: string;
  verdict: VerdictWord | null;
  onVerdict: (v: VerdictWord) => void;
  state?: Save;
  failure?: string;
  readOnly: boolean;
  onChange: (text: string) => void;
  onBlur: () => void;
  placeholder: string;
  bare?: boolean;
  /** D-399: under the answer of an "only confirm" item, its files. */
  extra?: React.ReactNode;
  /** D-402: the choices named on the item's one-choice gates. */
  picks?: Record<string, string>;
  onChoose?: (gate_row: string, choice: string) => void;
  name?: string;
}) {
  const id = `answer-${item.sme_question_id}`;
  if (item.kind === "gate") {
    const ask_id = `ask-${item.sme_question_id}`;
    const missing = state === "failed" && verdict === "meets" && !allChosen(item.choices ?? [], picks);
    return (
      <Body bare={bare} id={`item-${item.sme_question_id}`}>
        <p id={ask_id} className="flex flex-wrap items-baseline gap-x-2 text-body">
          {label && <span className="font-mono text-meta text-muted-foreground">{label}</span>}
          <span className="font-semibold">{ask}</span>
        </p>
        {text && <p className="font-reading text-table text-pretty">{text}</p>}
        <GateChoices lists={item.choices} value={picks} onChange={(row, c) => onChoose?.(row, c)} name={name} readOnly={readOnly} />
        {/* D-402: a We meet this with no choice says so under the list it needs. */}
        {missing && <FormError inline>Not saved. {failure ?? "Try again."}</FormError>}
        {readOnly ? (
          <p className={cn("text-table text-pretty whitespace-pre-wrap", !verdict && "text-tertiary")}>
            {verdict ? <b className="font-semibold">{VERDICT_LABEL[verdict]}.</b> : item.open ? "Not answered" : "Removed from your list"}
            {verdict && value.trim() ? ` ${value.trim()}` : ""}
          </p>
        ) : (
          <>
            <VerdictChoice labelledBy={ask_id} value={verdict} onChange={onVerdict} />
            <label htmlFor={id} className="text-meta font-semibold">
              {verdict === "cannot" ? (
                "Why not, and what would it take?"
              ) : verdict === "not_ours" ? (
                "Who should answer?"
              ) : (
                <>
                  Anything to add? <span className="font-normal text-muted-foreground">Optional</span>
                </>
              )}
            </label>
            <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={verdict === "cannot" ? "Say in a line why, and it saves." : verdict === "not_ours" ? "A name or a team. For example: Compliance, Lisa." : "What we would attach to show it, if anything."} rows={2} aria-invalid={state === "failed" || undefined} />
          </>
        )}
        {state === "failed" && !missing && <FormError inline>Not saved. {failure ?? "Try again."}</FormError>}
        {extra}
      </Body>
    );
  }
  return (
    <Body bare={bare} id={`item-${item.sme_question_id}`}>
      <label htmlFor={id} className="flex flex-wrap items-baseline gap-x-2 text-body">
        {label && <span className="font-mono text-meta text-muted-foreground">{label}</span>}
        <span className="font-semibold">{ask}</span>
      </label>
      {text && <p className="font-reading text-table text-pretty">{text}</p>}
      {readOnly ? (
        <p className={cn("text-table text-pretty whitespace-pre-wrap", !value.trim() && "text-tertiary")}>{value.trim() || (item.open ? "Not answered" : "Removed from your list")}</p>
      ) : (
        <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={placeholder} rows={3} aria-invalid={state === "failed" || undefined} />
      )}
      {state === "failed" && <FormError inline>Not saved. {failure ?? "Try again."}</FormError>}
    </Body>
  );
}

/** An item on its own (the one confirm) sits in a card; an item among the rows doesn't. */
function Body({ bare, id, children }: { bare: boolean; id: string; children: React.ReactNode }) {
  if (bare) return <div id={id} className="flex scroll-mt-16 flex-col gap-2">{children}</div>;
  return (
    <Card attrs={{ id }} className="scroll-mt-16" bodyClassName="flex flex-col gap-2 p-4">
      {children}
    </Card>
  );
}
