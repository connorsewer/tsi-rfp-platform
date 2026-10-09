"use client";

import Link from "next/link";
import { useQueryState } from "nuqs";
import { useEffect, useState } from "react";
import { Segmented } from "@/components/tsi/sub-nav";
import { AnswerBody, itemRef } from "@/components/write/answer-body";
import { useDockOpen } from "@/components/shell/right-dock";
import { AnswerStart } from "@/components/write/answer-start";
import { SectionHandOff } from "@/components/write/section-hand-off";
import { cn } from "@/lib/utils";
import { citedIds, stripMarkers } from "@/lib/write/citations";
import type { AboutNote, DocumentAnswer, DocumentNote, DocumentSection, NoteTone } from "@/lib/write/document";
import { firstOpen } from "@/lib/write/document-start";
import type { WriterBrief } from "@/lib/write/brief";
import { WriterBriefCard } from "@/components/write/writer-brief";

type Mode = "writing" | "print";

const TONE_DOT: Record<NoteTone, string> = {
  blocked: "bg-gov-blocked",
  contradicts: "bg-gov-contradicts",
  unbacked: "bg-gov-unverified",
};
const TONE_WORD: Record<NoteTone, string> = {
  blocked: "Can't be claimed",
  contradicts: "Contradicts the registry",
  unbacked: "No source backs this",
};

const anchor = (s: DocumentSection) => `section-${s.requirement_id ?? "opening"}`;

/** A section's "out with" marker as the page shows it (lib/write/word-out.ts). */
export interface SectionOut {
  name: string;
  mine: boolean;
  since: string;
}
const outWho = (o: SectionOut) => (o.mine ? "you" : o.name);
const outLine = (o: SectionOut) =>
  o.mine
    ? `In Word with you since ${o.since}. Bring the file back to end it.`
    : `In Word with ${o.name} since ${o.since}. An edit made here meanwhile comes back beside theirs, to pick or merge.`;
const answerAnchor = (requirementId: string) => `q-${requirementId}`;


/**
 * Draft › Document. Writing shows the answers in the reading face with their notes in the
 * margin. As it prints shows the same page in the brand template's face, without citations
 * or notes, so the writer sees what the buyer will. While the right dock is open the notes
 * fold into a dot beside the answer; the dot opens the answer's sources in Evidence.
 */
export function DocumentView({
  rfpId,
  sections,
  template,
  canWrite,
  draftCost,
  mineFirst,
  brief,
  desk,
  out = {},
}: {
  rfpId: string;
  sections: DocumentSection[];
  template: string;
  canWrite: boolean;
  draftCost: string | null;
  /** A writer's outline starts on their own sections ("Only mine"); a super admin's shows every section. */
  mineFirst: boolean;
  /** Who the bid is for, when it's due, the notes every answer follows and the win themes. */
  brief: WriterBrief | null;
  /** Writer view W3: take sections out to Word and bring the file back (WORD_DESK=on). */
  desk?: React.ReactNode;
  /** Sections with answers out in Word, by section key: who has them and since when. */
  out?: Record<string, SectionOut>;
}) {
  const [mode, setMode] = useState<Mode>("writing");
  // "Only mine" is offered when some sections are the person's and some aren't; it narrows the outline, never the page.
  const someMine = sections.some((s) => s.mine) && sections.some((s) => !s.mine);
  const [onlyMine, setOnlyMine] = useState(mineFirst);
  const listed = someMine && onlyMine ? sections.filter((s) => s.mine) : sections;
  const [, setEv] = useQueryState("ev");
  const folded = useDockOpen();
  const print = mode === "print";
  const outline = sections.length > 1;
  const total = sections.reduce((n, s) => n + s.total, 0);
  const drafted = sections.reduce((n, s) => n + s.drafted, 0);
  useEffect(() => {
    if (window.location.hash !== "#start") return;
    const id = firstOpen(sections);
    const target = id ? document.getElementById(answerAnchor(id)) : null;
    history.replaceState(null, "", target ? `#${target.id}` : window.location.pathname + window.location.search);
    target?.scrollIntoView({ block: "start" });
  }, [sections]);
  const answersHref = (requirementId: string) => `/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(requirementId)}`;

  if (total === 0) {
    return (
      <p className="mx-auto max-w-md py-16 text-center text-table text-pretty text-muted-foreground">
        The document fills in as questions come from Requirements. <Link href={`/rfps/${rfpId}/requirements`} className="text-link hover:underline focus-visible:focus-ring">Open Requirements</Link>
      </p>
    );
  }

  return (
    <div className="@container flex w-full min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="How the page looks"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "writing", label: "Writing" },
            { value: "print", label: "As it prints" },
          ]}
        />
        <span className="text-meta text-tertiary tabular-nums">
          {print ? `${template} template` : `${drafted} of ${total} drafted`}
        </span>
        {desk && <div className="ml-auto">{desk}</div>}
      </div>

      <div className={cn("grid grid-cols-1 gap-8", outline && "@4xl:grid-cols-[200px_minmax(0,1fr)]")}>
        {outline && (
          <nav aria-label="Sections" className="hidden @4xl:block">
            <div className="sticky top-4 flex max-h-[calc(100vh-2rem)] flex-col gap-3 overflow-y-auto">
              {brief && <WriterBriefCard brief={brief} className="border-b border-border px-2 pb-4" />}
              <ol className="flex flex-col gap-0.5">
                {listed.map((s) => (
                  <li key={anchor(s)}>
                    <a href={`#${anchor(s)}`} className="flex items-baseline gap-2 rounded-xs px-2 py-1 text-table hover:bg-surface-hover focus-visible:focus-ring">
                      <span className={cn("size-1.5 shrink-0 translate-y-[-1px] rounded-full", s.mine ? "bg-activity" : "bg-transparent")} aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{s.title ?? "Opening questions"}</span>
                        {out[s.requirement_id ?? "opening"] && <span className="truncate text-meta text-activity">In Word with {outWho(out[s.requirement_id ?? "opening"])}</span>}
                      </span>
                      <span className="text-meta text-tertiary tabular-nums">{s.review?.state === "ready" ? "Ready" : `${s.drafted}/${s.total}`}</span>
                    </a>
                  </li>
                ))}
              </ol>
              {someMine && (
                <button
                  type="button"
                  aria-pressed={onlyMine}
                  onClick={() => setOnlyMine((on) => !on)}
                  className="flex items-baseline justify-between gap-2 rounded-xs px-2 py-1 text-left text-table text-secondary-text hover:bg-surface-hover focus-visible:focus-ring"
                >
                  <span>Only mine</span>
                  <span className="text-meta text-tertiary">{onlyMine ? "On" : "Off"}</span>
                </button>
              )}
            </div>
          </nav>
        )}

        {brief && !print && (
          // Without an outline (or on a narrow page), the brief sits above the page instead.
          <WriterBriefCard brief={brief} className={cn("rounded-md border border-border bg-surface p-4", outline && "@4xl:hidden")} />
        )}
        {/* As it prints is a letter page with an inch of margin; Writing leaves room for the notes. */}
        <article className={cn("mx-auto w-full min-w-0 rounded-md border border-border py-10", print ? "paper max-w-[51rem] px-6 shadow-raised @3xl:px-18" : "max-w-[72rem] bg-surface px-6 @2xl:px-12")}>
          {sections.map((s) => (
            <section key={anchor(s)} id={anchor(s)} aria-label={s.title ?? "Opening questions"} className="scroll-mt-4 [&+&]:mt-10">
              {s.title && (
                <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                  <h2 className={cn("min-w-0 text-pretty", print ? "text-title-sm font-black text-[color:var(--paper-ink)]" : "font-reading text-figure font-semibold")}>{s.title}</h2>
                  {!print && s.requirement_id && <SectionHandOff rfpId={rfpId} section={s} canWrite={canWrite} />}
                </div>
              )}
              {!print && out[s.requirement_id ?? "opening"] && (
                <p className="mt-2 max-w-[68ch] border-l-2 border-activity pl-3 text-table text-pretty text-secondary-text">{outLine(out[s.requirement_id ?? "opening"])}</p>
              )}
              {!print && s.review?.returned && (
                <p className="mt-2 max-w-[68ch] border-l-2 border-activity pl-3 text-table text-pretty text-secondary-text">
                  {s.review.by_name} reopened this{s.review.reason ? `: “${s.review.reason}”` : "."} Mark it ready again when it&rsquo;s done.
                </p>
              )}
              <div className="mt-4 flex flex-col gap-6">
                {s.blocks.map((b) =>
                  b.kind === "heading" ? (
                    <h3 key={b.requirement_id} className={cn("mt-2", print ? "text-title-sm font-semibold text-[color:var(--paper-ink)]" : "font-reading text-title font-semibold")}>
                      {b.text}
                    </h3>
                  ) : (
                    <Answer
                      key={b.requirement_id}
                      a={b}
                      print={print}
                      folded={folded}
                      edit={answersHref(b.requirement_id)}
                      openSources={(id) => void setEv(id)}
                      start={canWrite && !print ? <AnswerStart rfpId={rfpId} requirementId={b.requirement_id} cost={draftCost} declined={b.declined} answersHref={answersHref(b.requirement_id)} /> : null}
                    />
                  ),
                )}
              </div>
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}

function Answer({ a, print, folded, edit, openSources, start }: { a: DocumentAnswer; print: boolean; folded: boolean; edit: string; openSources: (ev: string) => void; start: React.ReactNode }) {
  const notes = a.item?.notes ?? [];
  const count = notes.length + a.about.length;
  const showMargin = !print && !folded && count > 0;
  const titles = [...notes.map((n) => `${TONE_WORD[n.tone]}: ${n.phrase}`), ...a.about.map((n) => capital(n.kind))].join("\n");
  const dotTone = notes[0] ? TONE_DOT[notes[0].tone] : a.about.some((n) => n.urgent) ? TONE_DOT.unbacked : "bg-tertiary";
  const dotLabel = `${count} ${count === 1 ? "note" : "notes"} on ${a.label}`;
  const firstSource = a.item ? (a.item.sourceSet?.[0]?.content_item_id ?? citedIds(a.item.text)[0] ?? null) : null;
  return (
    <div id={answerAnchor(a.requirement_id)} className={cn("scroll-mt-4 grid gap-x-8 gap-y-2", !print && "@5xl:grid-cols-[minmax(0,68ch)_minmax(0,1fr)]")}>
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className={cn("flex items-baseline gap-2", print ? "text-table font-semibold text-[color:var(--paper-ink)]" : "text-meta text-tertiary")}>
          {!print && <span className="font-mono tabular-nums">{a.label}</span>}
          <span className="min-w-0 text-pretty">{a.question}</span>
          {!print && (
            <span className="ml-auto flex shrink-0 items-baseline gap-2">
              {a.owner_name && <span className={a.mine ? "text-activity" : undefined}>{a.mine ? "You" : a.owner_name}</span>}
              {folded &&
                count > 0 &&
                (firstSource && a.item ? (
                  <button
                    type="button"
                    onClick={() => openSources(itemRef(firstSource, a.item!.response_item_id))}
                    title={titles}
                    aria-label={`${dotLabel}. Open its sources`}
                    className="grid size-4 place-items-center rounded-full focus-visible:focus-ring"
                  >
                    <span className={cn("size-1.5 rounded-full", dotTone)} aria-hidden />
                  </button>
                ) : (
                  // An answer with notes but nothing to know about it, and no source to open: the dot opens the answer itself.
                  <Link href={a.about[0]?.href ?? edit} title={titles} aria-label={`${dotLabel}. ${a.about[0] ? capital(a.about[0].kind) : "Open the answer"}`} className="grid size-4 place-items-center rounded-full focus-visible:focus-ring">
                    <span className={cn("size-1.5 rounded-full", dotTone)} aria-hidden />
                  </Link>
                ))}
              {(a.item || !start) && (
                <Link href={edit} className="text-link hover:underline focus-visible:focus-ring">
                  {a.item ? "Edit" : "Draft"}
                </Link>
              )}
            </span>
          )}
        </p>
        {a.item ? (
          // The selection bar acts on one answer's words, and finds the answer by these marks.
          <div data-answer={print ? undefined : a.requirement_id} data-item={print ? undefined : a.item.response_item_id}>
            <AnswerBody
              quiet
              text={print ? stripMarkers(a.item.text) : a.item.text}
              responseItemId={a.item.response_item_id}
              sourceSet={print ? null : a.item.sourceSet}
              passages={a.item.passages}
              flagged={print ? [] : notes}
            />
          </div>
        ) : (
          (start ?? <p className={cn("text-table italic", print ? "text-[color:var(--paper-ink)] opacity-50" : "text-tertiary")}>Not drafted yet</p>)
        )}
      </div>
      {showMargin && <Margin notes={notes} about={a.about} />}
    </div>
  );
}

const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** The words' notes first (they are marked in the text), then what to know about the question: the same notes Answers shows. */
function Margin({ notes, about }: { notes: DocumentNote[]; about: AboutNote[] }) {
  return (
    <aside aria-label="Notes" className="flex flex-col gap-2 border-l border-border pl-3 text-meta @5xl:mt-6">
      {notes.map((n, i) => (
        <div key={i} className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-secondary-text">
            <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[n.tone])} aria-hidden />
            {TONE_WORD[n.tone]}
          </span>
          <span className="text-pretty text-tertiary">{n.detail}</span>
        </div>
      ))}
      {about.map((n) => (
        <div key={n.key} className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            <span className={cn("size-1.5 shrink-0 rounded-full", n.urgent ? TONE_DOT.unbacked : "bg-tertiary")} aria-hidden />
            <Link href={n.href} className="text-secondary-text underline-offset-2 hover:underline focus-visible:focus-ring">
              {capital(n.kind)}
            </Link>
          </span>
          <span className="line-clamp-4 text-pretty text-tertiary">{n.text}</span>
        </div>
      ))}
    </aside>
  );
}
