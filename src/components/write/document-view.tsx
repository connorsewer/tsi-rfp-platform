"use client";

import { Ellipsis, FileText } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { openCommentForm } from "@/components/write/comment-store";
import { AnswerFigures } from "@/components/exhibits/figure-slot";
import Link from "@/components/ui/link";
import { useQueryState } from "nuqs";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "@/components/tsi/sub-nav";
import { AnswerBody, itemRef } from "@/components/write/answer-body";
import { useDockOpen } from "@/components/shell/right-dock";
import { AnswerStart } from "@/components/write/answer-start";
import { DraftAll } from "@/components/write/list-acts";
import { DocumentEdit } from "@/components/write/document-edit";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { SectionHandOff } from "@/components/write/section-hand-off";
import { cn } from "@/lib/utils";
import { BestGuessBlock, type Decide, type Write } from "./best-guess";
import { ChangesReview, RecordsAsProvider, type AcceptApprove, type Decide as DecideChange, type Place, type PlaceFact, type Redo } from "@/components/export/changes-review";
import type { ChangeRow } from "@/lib/export/changes-view";
import type { GuessView } from "@/lib/write/best-guess-view";
import { citedIds, stripMarkersKeepLines } from "@/lib/write/citations";
import type { AboutNote, DocumentAnswer, DocumentHeading, DocumentNote, DocumentSection, NoteTone } from "@/lib/write/document";
import { firstOpen } from "@/lib/write/document-start";
import type { WriterBrief } from "@/lib/write/brief";
import { WriterBriefCard } from "@/components/write/writer-brief";
import { Sheet } from "@/components/tsi/sheet";
import { EmptyState } from "@/components/tsi/empty-state";
import { Tip } from "@/components/tsi/tip";
import { TextLink, LINK_ALONE } from "@/components/tsi/text-link";
import { CommentThreads, type CommentPerson } from "@/components/write/comment-threads";
import { useCommentDraft } from "@/components/write/comment-store";
import type { ThreadView } from "@/lib/comments/comments";
import { count as counted } from "@/lib/format/count";
import { LeadInNote } from "@/components/write/lead-in-note";
import { InstructionCheck } from "@/components/write/instruction-check";
import type { PlacementState } from "@/lib/export/compliance-suggest";
import { plainDetail } from "@/components/tsi/governance-map";
import { EVERY_DRAFTED, notDrafted } from "@/lib/write/not-drafted";
import { ANSWER_ONLY_LINE } from "@/lib/extract/question-print-words";
import { isApprovedStatus } from "@/lib/review/approved";
import { filterCounts, MARK_WORDS, shows, stepFrom, type AnswerMark, type ShowFilter } from "@/lib/write/answer-mark";
import { useHeldKeys } from "@/components/shell/undo";
import { useKeys } from "@/components/shell/keymap";
import { usePathname, useRouter } from "next/navigation";
import { Sheet as SidePanel, SheetContent as SidePanelContent, SheetTitle as SidePanelTitle } from "@/components/ui/sheet";
import { ApproveCleanDialog } from "@/components/write/approve-clean-dialog";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { chipName } from "@/lib/format/file-name";
import { chosenFile, sectionsOfFile, type DocumentFile } from "@/lib/write/document-file";

type Mode = "writing" | "print";

const TONE_DOT: Record<NoteTone, string> = {
  blocked: "bg-gov-blocked",
  contradicts: "bg-gov-contradicts",
  unbacked: "bg-gov-unverified",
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
  files = [],
  template,
  canWrite,
  draftCost,
  mineFirst,
  brief,
  desk,
  out = {},
  save,
  draftAll,
  instructions,
  threads = {},
  me = "You",
  people = [],
  marks,
  guesses,
  changes,
  approve = null,
  needs = null,
}: {
  rfpId: string;
  sections: DocumentSection[];
  /** D-590: the files the questions came from; with more than one, the File menu shows one at a time (`?file=`). */
  files?: DocumentFile[];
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
  /** An answer is edited where it sits, saved as its next version (`saveEdit`). */
  save?: (formData: FormData) => Promise<ReviewActionResult>;
  /** Change 11: the one Draft all, on the page's top line; each undrafted answer keeps a quiet start of its own. */
  draftAll?: { remaining: number; cost: string | null; running: boolean; run: (rfp_id: string) => Promise<{ ok: boolean; message: string }>; scope?: string | null } | null;
  /** D-208: where the mandatory instructions stand against the response, with the press that looks. */
  instructions?: { state: PlacementState; check: (rfp_id: string) => Promise<{ ok: boolean; message: string }> } | null;
  /** D-204: each answer's comment threads, by question. */
  threads?: Record<string, ThreadView[]>;
  /** The reader's name, on a comment they just wrote. */
  me?: string;
  /** Who a comment can be for: everyone on People. */
  people?: CommentPerson[];
  /** Lite Draft page: each question's one mark, from `answerMarks` (the same read as Approve N clean). */
  marks?: Record<string, AnswerMark>;
  /** Design, 14 Nov: Signet's best guess on each row marked Best guess, to read, edit and keep in place; null for a viewer. */
  guesses?: { views: Record<string, GuessView>; me: string; cost: string | null; decide: Decide; write: Write } | null;
  /** Design, 14 Nov: each row marked Change waiting shows its old and new words, decided in place with the changes page's own acts; null for a viewer. */
  changes?: { rows: Record<string, ChangeRow[]>; decide: DecideChange; acceptApprove: AcceptApprove; redo: Redo; place: Place; placeFact: PlaceFact } | null;
  /** Approve N clean answers, on the page's top row (the same dialog and act as Answers). */
  approve?: { clean: number; run: (rfp_id: string) => Promise<{ ok: boolean; message: string }> } | null;
  /**
   * Upload-to-draft P3 (board 4): Draft opens on Needs you. The filter from the URL, the order J and K walk, the open
   * answer and its card (built on the server, with the one acts bar), and whether Signet is drafting the rest.
   */
  needs?: { show: ShowFilter; order: string[]; focusId: string | null; focus: React.ReactNode; running: boolean } | null;
}) {
  const [confirmClean, setConfirmClean] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  // D-590: one file's questions, as the Requirements File menu names it. The page-wide count, Draft all, Approve N clean and Word keep the whole RFP.
  // Not shallow: Needs you's order and open card are built on the server for the file shown.
  const [fileParam, setFile] = useQueryState("file", { shallow: false });
  // An open answer from another file leaves the URL with the file it came from (Code SHOULD).
  const [, setOpen] = useQueryState("a");
  const file = chosenFile(files, fileParam);
  const page = useMemo(() => (file ? sectionsOfFile(sections, file) : sections), [sections, file]);
  // A section's hand-off (Mark ready, its count of answers left, Approve its clean answers) is the whole section's, whichever file shows.
  // Design: while one file shows, the acts that take the whole RFP say so.
  const scope = file ? " in the RFP" : undefined;
  const whole = useMemo(() => new Map(sections.map((s) => [anchor(s), s] as const)), [sections]);
  const here = useMemo(() => (file ? new Set(page.flatMap((s) => s.blocks).map((b) => b.requirement_id)) : null), [file, page]);
  const markMap = useMemo(() => new Map(Object.entries(marks ?? {})), [marks]);
  // D-100 (Code MUST 3): an approval held for Undo is approved here at once, in every count and in J and K.
  const heldKeys = useHeldKeys();
  const held = useMemo(() => new Set(heldKeys.filter((k) => k.startsWith("approve:")).map((k) => k.slice("approve:".length))), [heldKeys]);
  const markOf = (id: string): AnswerMark | undefined => (held.has(id) ? "approved" : markMap.get(id));
  const counts = useMemo(() => filterCounts(here ? new Map([...markMap].filter(([id]) => here.has(id))) : markMap, held), [here, markMap, held]);
  const show: ShowFilter = needs?.show ?? "all";
  const order = useMemo(() => (needs?.order ?? []).filter((id) => !held.has(id) && (!here || here.has(id))), [needs?.order, held, here]);
  const router = useRouter();
  const pathname = usePathname();
  // The file shown stays as J, K and the filter move.
  const hrefOf = (q: Record<string, string>) => `${pathname}?${new URLSearchParams(file ? { ...q, file } : q)}`;
  const goTo = (q: Record<string, string>) => router.push(hrefOf(q), { scroll: false });
  const focusId = needs?.focusId && !held.has(needs.focusId) ? needs.focusId : null;
  const approvedIn = (s: DocumentSection) => s.blocks.filter((b) => b.kind === "answer" && markOf(b.requirement_id) === "approved").length;
  const needsIn = (s: DocumentSection) => s.blocks.filter((b): b is DocumentAnswer => b.kind === "answer" && order.includes(b.requirement_id));
  // D-530: the section's "Approve N clean answers" counts the rows under it marked Clean, so the two always agree.
  const cleanIn = (s: DocumentSection) => s.blocks.filter((b) => b.kind === "answer" && markMap.get(b.requirement_id) === "clean").length;
  const [mode, setMode] = useState<Mode>("writing");
  // "Only mine" is offered when some sections are the person's and some aren't; it narrows the outline, never the page.
  const someMine = page.some((s) => s.mine) && page.some((s) => !s.mine);
  const [onlyMine, setOnlyMine] = useState(mineFirst);
  const listed = someMine && onlyMine ? page.filter((s) => s.mine) : page;
  const [, setEv] = useQueryState("ev");
  const folded = useDockOpen();
  const print = mode === "print";
  const outline = page.length > 1;
  const total = sections.reduce((n, s) => n + s.total, 0);
  const drafted = sections.reduce((n, s) => n + s.drafted, 0);
  // D-522: with marks, a question waiting on its best guess has that mark, not "not drafted", as the rows and Show say.
  const waitingDraft = marks ? Object.values(marks).filter((m) => m === "not_drafted").length : total - drafted;
  const [editing, setEditing] = useState<string | null>(null);
  const mineAnswers = sections.flatMap((s) => s.blocks).filter((b): b is DocumentAnswer => b.kind === "answer" && b.mine);
  const yours = mineAnswers.length ? { count: mineAnswers.length, undrafted: mineAnswers.filter((a) => !a.item).length } : null;
  const keepPlace = useReadingPlace();
  useEffect(() => {
    if (window.location.hash !== "#start") return;
    const id = firstOpen(sections, mineFirst);
    const target = id ? document.getElementById(answerAnchor(id)) : null;
    history.replaceState(null, "", target ? `#${target.id}` : window.location.pathname + window.location.search);
    target?.scrollIntoView({ block: "start" });
  }, [sections, mineFirst]);
  const openIn = (s: DocumentSection) => s.blocks.reduce((n, b) => n + (b.kind === "answer" ? (threads[b.requirement_id] ?? []).filter((t) => !t.resolved).length : 0), 0);
  const answersHref = (requirementId: string) => `/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(requirementId)}`;

  if (total === 0) {
    return (
      // Rule 14: left-aligned, never centred.
      <EmptyState icon={FileText} variant="panel" title="The document fills in as questions come from Requirements." action={<TextLink href={`/rfps/${rfpId}/requirements`}>Open Requirements</TextLink>} />
    );
  }

  const countLine = (
    <>
      {print ? `${template} template` : waitingDraft > 0 ? `${notDrafted(waitingDraft)}${file ? " in all files" : ""}` : EVERY_DRAFTED}
      {/* Design, 14 Nov: the count and Draft all must agree, or say why not (a declined question, a list a person still confirms). */}
      {!print && draftAll && !draftAll.running && waitingDraft > draftAll.remaining && ` · Draft all skips ${waitingDraft - draftAll.remaining} that ${waitingDraft - draftAll.remaining === 1 ? "needs" : "need"} a person first`}
      {!print && draftAll?.running && " · drafting the rest now"}
    </>
  );
  const step = (by: 1 | -1) => {
    const id = stepFrom(order, focusId, by);
    if (id) goTo({ a: id });
  };
  const listing = marks && needs && !print;
  return (
    <div className="@container flex w-full min-w-0 flex-col gap-4">
      {print && <p className="text-meta text-tertiary tabular-nums">{countLine}</p>}
      {listing && <NeedsKeys enabled={show === "needs"} step={step} />}
      {/* Design MUST 6: the filter is a row of its own, full width on a phone; the mode, sections and Word go below it. */}
      {listing && (
        <div className="flex">
          <Segmented
            label="Show"
            wide
            className="@xl:w-auto"
            value={show === "clean" ? "needs" : show}
            onValueChange={(v) => goTo({ show: v })}
            options={[
              { value: "needs", label: "Needs you", name: "Needs you", count: counts.needs },
              { value: "all", label: "All", name: "All", count: counts.all },
              { value: "approved", label: "Approved", name: "Approved", count: counts.approved },
            ]}
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="How the page looks"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "writing", label: "Writing" },
            { value: "print", label: "As in Word" },
          ]}
        />
        {files.length > 1 && (
          <FacetMenu
            name="File"
            anyLabel="All files"
            value={file}
            options={files.map((f) => f.id)}
            labelFor={(v) => files.find((f) => f.id === v)?.name ?? v}
            faceFor={(v) => chipName(files.find((f) => f.id === v)?.name ?? v)}
            count={(v) => files.find((f) => f.id === v)?.questions ?? 0}
            onChange={(v) => {
              void setOpen(null);
              void setFile(v);
            }}
          />
        )}
        {!print && marks && outline && (
          <ChoiceSelect
            aria-label="Go to a section"
            className="w-auto @4xl:hidden"
            value=""
            placeholder="Go to section"
            onValueChange={(v) => document.getElementById(v)?.scrollIntoView({ block: "start" })}
            options={listed.map((x) => ({ value: anchor(x), label: `${x.title ?? "Opening questions"} · ${approvedIn(x)} of ${x.total} approved` }))}
          />
        )}
        {/* Design MUST 4: the brief stays one press away, in a side panel, never lost. */}
        {brief && !print && (
          <button type="button" className={cn(LINK_ALONE, "pointer-coarse:min-h-11")} onClick={() => setBriefOpen(true)}>
            Writer brief
          </button>
        )}
        {!print && canWrite && draftAll && !draftAll.running && draftAll.remaining > 0 && (
          <DraftAll rfpId={rfpId} remaining={draftAll.remaining} cost={draftAll.cost} draftAll={draftAll.run} scope={scope} />
        )}
        {desk && <div className="ml-auto">{desk}</div>}
        {!listing && !print && canWrite && approve && approve.clean > 0 && (
          <Button size="sm" className={cn(!desk && "ml-auto")} onClick={() => setConfirmClean(true)}>
            Approve {counted(approve.clean, "clean answer")}
            {scope}
          </Button>
        )}
      </div>
      {brief && (
        <SidePanel open={briefOpen} onOpenChange={setBriefOpen}>
          <SidePanelContent side="right" className="w-full gap-4 overflow-y-auto px-5 pt-5 pb-8 sm:max-w-md">
            <SidePanelTitle className="text-title-sm font-semibold">Writer brief</SidePanelTitle>
            <WriterBriefCard bare brief={brief} yours={yours} />
          </SidePanelContent>
        </SidePanel>
      )}
      {approve && <ApproveCleanDialog rfpId={rfpId} clean={approve.clean} approveClean={approve.run} open={confirmClean} onOpenChange={setConfirmClean} scope={scope} />}
      {!print && canWrite && draftAll?.scope && !draftAll.running && draftAll.remaining > 0 && <p className="-mt-2 text-meta text-tertiary">{draftAll.scope}</p>}
      {listing && canWrite && approve && (show === "clean" ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
          <span>{counted(counts.clean, "clean answer")}, as the document.</span>
          <button type="button" className={cn(LINK_ALONE, "pointer-coarse:min-h-11")} onClick={() => goTo({ show: "needs" })}>
            Back to Needs you
          </button>
        </p>
      ) : approve.clean > 0 ? (
        // Design MUST 7: the clean answers as one line, with the existing dialog behind Approve N.
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-success/30 bg-success/5 px-4 py-3 text-table">
          <p className="min-w-0 flex-[1_1_18rem] text-pretty">
            <span className="font-semibold">{approve.clean === 1 ? "1 clean answer is ready." : `${approve.clean.toLocaleString()} clean answers are ready.`}</span> {CLEAN_RULE}
          </p>
          <Button variant="outline" className="pointer-coarse:min-h-11" onClick={() => goTo({ show: "clean" })}>
            Review them
          </Button>
          <Button variant="outline" className="pointer-coarse:min-h-11" onClick={() => setConfirmClean(true)}>
            Approve {approve.clean.toLocaleString()}
          </Button>
        </div>
      ) : null)}

      <div className={cn("grid grid-cols-1 gap-8", outline && "@4xl:grid-cols-[200px_minmax(0,1fr)]")}>
        {outline && (
          <nav aria-label="Sections" className="hidden @4xl:block">
            <div className="sticky top-4 flex max-h-[calc(100vh-2rem)] flex-col gap-3 overflow-y-auto">
              {marks && <p className="px-2 text-meta text-tertiary">{show === "needs" ? "Needs you by section" : "Approved by section"}</p>}
              <ol className="flex flex-col gap-0.5">
                {listed.map((s) => (
                  <li key={anchor(s)}>
                    <a href={show === "needs" ? (needsIn(s)[0] ? hrefOf({ a: needsIn(s)[0].requirement_id }) : `${hrefOf({ show: "all" })}#${anchor(s)}`) : `#${anchor(s)}`} className="flex items-baseline gap-2 rounded-xs px-2 py-1 text-table hover:bg-surface-hover focus-visible:focus-ring">
                      <span className={cn("size-1.5 shrink-0 translate-y-[-1px] rounded-full", s.mine ? "bg-activity" : "bg-transparent")} aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={marks ? "line-clamp-2 text-pretty" : "truncate"}>{s.title ?? "Opening questions"}</span>
                        {out[s.requirement_id ?? "opening"] && <span className="truncate text-meta text-activity">In Word with {outWho(out[s.requirement_id ?? "opening"])}</span>}
                        {openIn(s) > 0 && <span className="truncate text-meta text-tertiary">{counted(openIn(s), "open comment")}</span>}
                      </span>
                      <span className="text-meta text-tertiary tabular-nums">{s.review?.state === "ready" ? "Ready" : marks && show === "needs" ? needsIn(s).length : marks ? `${approvedIn(s)} of ${s.total}` : `${s.drafted}/${s.total}`}</span>
                    </a>
                  </li>
                ))}
              </ol>
              {someMine && !marks && (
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

        {/* As it prints is a letter page with an inch of margin, centred; Writing starts at the brief's left edge and leaves room for the notes. */}
        {listing && show === "needs" ? (
          <NeedsList sections={page} order={order} focusId={focusId} focus={focusId ? needs!.focus : null} markOf={markOf} running={needs!.running} />
        ) : (
        <Sheet ref={keepPlace} print={print}>
            {page.map((s) => (
              <section key={anchor(s)} id={anchor(s)} aria-label={s.title ?? "Opening questions"} className="scroll-mt-4 [&+&]:mt-10">
                {s.title && !(print && s.print === "hidden") && (
                  <div data-row={print ? undefined : (s.requirement_id ?? undefined)} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                    <h2 className={cn("min-w-0 text-pretty", print ? cn("text-title-sm font-black", s.print === "inside" ? "text-[color:var(--paper-accent)]" : "text-[color:var(--paper-ink)]") : "font-reading text-figure font-semibold")}>
                      {s.title}
                      {!print && <PrintTag print={s.print} />}
                    </h2>
                    {!print && s.requirement_id && <SectionHandOff rfpId={rfpId} section={whole.get(anchor(s)) ?? s} canWrite={canWrite} clean={approve ? cleanIn(whole.get(anchor(s)) ?? s) : 0} />}
                  </div>
                )}
                {!print && out[s.requirement_id ?? "opening"] && (
                  <p className="mt-2 max-w-[68ch] border-l-2 border-activity pl-3 text-table text-pretty text-secondary-text">{outLine(out[s.requirement_id ?? "opening"])}</p>
                )}
                {!print && s.review?.returned && (
                  <p className="mt-2 max-w-[68ch] border-l-2 border-activity pl-3 text-table text-pretty text-secondary-text">
                    {s.review.by_name} reopened this{s.review.reason ? `: “${s.review.reason}”` : "."} Mark it ready again when it is done.
                  </p>
                )}
                <div className={cn("flex flex-col gap-6", (s.title || print) && "mt-4")}>
                  {s.blocks.map((b, i) =>
                    b.kind === "heading" ? (
                      print && b.print === "hidden" ? null : (
                        <h3 key={b.requirement_id} className={cn("mt-2", print ? cn("text-title-sm font-semibold", b.print === "inside" ? "text-[color:var(--paper-accent)]" : "text-[color:var(--paper-ink)]") : "font-reading text-title font-semibold")}>
                          {b.text}
                          {!print && <PrintTag print={b.print} />}
                        </h3>
                      )
                    ) : b.kind === "lead_in" ? (
                      // D-221: the RFP's words, carried into the response as they are; nothing to answer.
                      <p key={b.requirement_id} data-row={print ? undefined : b.requirement_id} className={cn("text-pretty", print ? "text-table text-[color:var(--paper-ink)]" : "max-w-[68ch] font-reading text-body")}>
                        {!print && b.label && <span className="mr-2 font-mono text-meta tabular-nums text-tertiary">{b.label}</span>}
                        {b.text}
                      </p>
                    ) : !print && marks && !shows(show, markOf(b.requirement_id)) ? null : (
                      <Fragment key={b.requirement_id}>
                      {/* With no headings set, the labels' sections head the page as Answers names them; the Word file has no such heading, so As in Word leaves them out. */}
                      {!print && b.group && b.group !== groupBefore(s.blocks, i) && <h3 className="mt-2 font-reading text-title font-semibold">{b.group}</h3>}
                      <Answer
                        rfpId={rfpId}
                        a={b}
                        mark={markOf(b.requirement_id)}
                        waiting={print ? null : guesses?.views[b.requirement_id] ? (
                          <BestGuessBlock rfpId={rfpId} requirementId={b.requirement_id} guess={guesses.views[b.requirement_id]} me={guesses.me} cost={guesses.cost} canWrite={canWrite} decide={guesses.decide} write={guesses.write} quiet={!b.item} />
                        ) : changes?.rows[b.requirement_id]?.length ? (
                          <RecordsAsProvider name={me}>
                            <ChangesReview inline rows={changes.rows[b.requirement_id]} decide={changes.decide} acceptApprove={changes.acceptApprove} redo={changes.redo} place={changes.place} placeFact={changes.placeFact} resolves />
                          </RecordsAsProvider>
                        ) : null}
                        threads={threads[b.requirement_id] ?? []}
                        me={me}
                        people={people}
                        print={print}
                        folded={folded}
                        edit={answersHref(b.requirement_id)}
                        openSources={(id) => void setEv(id)}
                        canWrite={canWrite}
                        editor={
                          save && b.item && editing === b.requirement_id ? (
                            <DocumentEdit
                              label={b.label}
                              responseItemId={b.item.response_item_id}
                              text={b.item.text}
                              version={b.item.version}
                              approved={isApprovedStatus(b.status)}
                              sourceSet={b.item.sourceSet}
                              flagged={b.item.notes}
                              save={save}
                              onDone={() => setEditing(null)}
                            />
                          ) : null
                        }
                        onEdit={save && canWrite && !print ? () => setEditing(b.requirement_id) : undefined}
                        start={canWrite && !print ? <AnswerStart rfpId={rfpId} requirementId={b.requirement_id} label={b.label} cost={draftCost} declined={b.declined} held={b.held} heldWords={b.held_words} heldList={b.held_list} answersHref={answersHref(b.requirement_id)} /> : null}
                      />
                      </Fragment>
                    ),
                  )}
                </div>
              </section>
            ))}
          </Sheet>
        )}
      </div>
      {/* D-208's instructions line sits at the foot of All until it moves to Send (P5), so nothing is lost. */}
      {!print && canWrite && instructions && (!listing || show === "all") && <InstructionCheck rfpId={rfpId} state={instructions.state} check={instructions.check} />}
    </div>
  );
}

/** The clean rule in one plain sentence (clean-approve.ts, D-530). */
const CLEAN_RULE = "From the Library, with no blanks, no prices and no promises.";

/** Design SHOULD: the rows after the open one, one line each, 15 then Show N more. */
const ROWS_SHOWN = 15;

/** P3: J and K walk Needs you, on the page layer; the open card's acts bar owns A and E (Code). */
function NeedsKeys({ enabled, step }: { enabled: boolean; step: (by: 1 | -1) => void }) {
  useKeys(
    [
      { keys: "j", moves: true, label: "Next answer that needs you", enabled, run: () => step(1) },
      { keys: "k", moves: true, label: "Previous answer that needs you", enabled, run: () => step(-1) },
    ],
    { group: "Draft" },
  );
  return null;
}

/**
 * Upload-to-draft P3 (board 4): Needs you. The open answer's card, then the rest one line each, in the order J walks.
 * A row's press opens it as the card. Nothing here is a record: Skip and the order are the page's, not the answer's.
 */
function NeedsList({
  sections,
  order,
  focusId,
  focus,
  markOf,
  running,
}: {
  sections: DocumentSection[];
  order: string[];
  focusId: string | null;
  focus: React.ReactNode;
  markOf: (id: string) => AnswerMark | undefined;
  running: boolean;
}) {
  const [more, setMore] = useState(false);
  const byId = useMemo(() => new Map(sections.flatMap((s) => s.blocks).flatMap((b) => (b.kind === "answer" ? [[b.requirement_id, b] as const] : []))), [sections]);
  if (!order.length && !focus) return <p className="text-body text-muted-foreground">Nothing here yet.</p>;
  const rest = order.filter((id) => id !== focusId);
  const shown = more ? rest : rest.slice(0, ROWS_SHOWN);
  const place = (id: string) => order.indexOf(id) + 1;
  return (
    <div className="flex min-w-0 max-w-[820px] flex-col gap-3">
      {focus}
      {shown.length > 0 && (
        <ol aria-label="Other answers that need you" className="flex flex-col gap-2">
          {shown.map((id) => {
            const a = byId.get(id);
            if (!a) return null;
            const m = markOf(id);
            const word = running && m === "not_drafted" ? "Signet is drafting" : m ? (MARK_WORDS[m].mark ?? (m === "not_drafted" ? "Not drafted" : null)) : null;
            return (
              <li key={id}>
                <Link href={`?a=${encodeURIComponent(id)}`} scroll={false} className="flex min-h-11 items-center gap-3 rounded-md border border-border px-4 py-2 text-table hover:bg-surface-hover focus-visible:focus-ring">
                  <span className="min-w-[2ch] shrink-0 text-right text-meta text-tertiary tabular-nums">{place(id)}</span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-pretty">
                    <span className="font-mono text-meta text-tertiary">{a.label}</span> {a.question}
                  </span>
                  {word && <span className="shrink-0 text-meta text-secondary-text">{word}</span>}
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      {!more && rest.length > ROWS_SHOWN && (
        <button type="button" className={cn(LINK_ALONE, "self-start pointer-coarse:min-h-11")} onClick={() => setMore(true)}>
          Show {(rest.length - ROWS_SHOWN).toLocaleString()} more
        </button>
      )}
      {/* Design MUST 3: the keys line takes no room on a screen with no keyboard. */}
      <p className="text-meta text-tertiary pointer-coarse:hidden">
        Keys: J next · K back · A approve · E edit.
      </p>
    </div>
  );
}

function Answer({
  rfpId,
  a,
  mark,
  waiting,
  threads,
  me,
  people,
  print,
  folded,
  edit,
  openSources,
  start,
  canWrite,
  editor,
  onEdit,
}: {
  rfpId: string;
  a: DocumentAnswer;
  /** Lite Draft page: the answer's one mark, and its one act on the row. */
  mark?: AnswerMark;
  /** Design, 14 Nov: what waits on the row (Signet's best guess, or a change's old and new words), shown to read and decide in place, so the row never asks to accept words it does not show. */
  waiting?: React.ReactNode;
  threads: ThreadView[];
  me: string;
  people: CommentPerson[];
  print: boolean;
  folded: boolean;
  edit: string;
  openSources: (ev: string) => void;
  start: React.ReactNode;
  canWrite: boolean;
  /** The editor, while this answer is being edited in place. */
  editor: React.ReactNode;
  onEdit?: () => void;
}) {
  const notes = a.item?.notes ?? [];
  const count = notes.length + a.about.length;
  const showMargin = !print && !folded && !editor && count > 0;
  const titles = [...notes.map((n) => `${n.label}: ${n.phrase}`), ...a.about.map((n) => capital(n.kind))].join("\n");
  const dotTone = notes[0] ? TONE_DOT[notes[0].tone] : a.about.some((n) => n.urgent) ? "bg-foreground" : "bg-tertiary";
  const dotLabel = `${count} ${count === 1 ? "note" : "notes"} on ${a.label}`;
  const drafting = useCommentDraft()?.requirementId === a.requirement_id;
  // The margin holds the notes when there is room for them, and the comments always, out of As it prints.
  const showThreads = !print && (threads.length > 0 || drafting);
  const marked = useMemo(() => threads.flatMap((t) => (!t.resolved && t.words ? [{ phrase: t.words, thread: t.thread_id }] : [])), [threads]);
  // The row's one act when its mark asks for one; what waits on the row has its own buttons instead.
  const markAct = !!mark && !!MARK_WORDS[mark].act && canWrite && !editor && !waiting;
  // While the row decides what waits on it, Edit lives in More too.
  const quietAct = markAct || !!waiting;
  const firstSource = a.item ? (a.item.sourceSet?.[0]?.content_item_id ?? citedIds(a.item.text)[0] ?? null) : null;
  return (
    <div id={answerAnchor(a.requirement_id)} data-row={print ? undefined : a.requirement_id} className={cn("scroll-mt-4 grid gap-x-8 gap-y-2", !print && "@5xl:grid-cols-[minmax(0,68ch)_minmax(0,1fr)]")}>
      {/* The answer keeps the reading measure when the notes drop beneath it on a narrower page. */}
      <div className={cn("flex min-w-0 flex-col gap-1.5", !print && "max-w-[68ch]")}>
        {!print && <LeadInNote rows={a.lead_in} className="mb-1" />}
        {!(print && a.answer_only) && <p className={cn("flex items-baseline gap-x-2", print ? "text-table font-semibold text-[color:var(--paper-ink)]" : "flex-wrap gap-y-1 text-meta text-tertiary")}>
          {!print && <span className="font-mono tabular-nums">{a.label}</span>}
          {/* The mark leads: it is what to read first, with its one act beside it (Design, 14 Nov). */}
          {!print && mark && MARK_WORDS[mark].mark && <MarkChip mark={mark} />}
          {!print && markAct && <TextLink href={edit}>{MARK_WORDS[mark!].act}</TextLink>}
          {/* On a narrow page the question takes its own full line under the number and mark. */}
          <span className={cn("min-w-0 text-pretty wrap-break-word", !print && "order-last basis-full")}>{a.question}</span>
          {!print && (
            <span className="ml-auto flex shrink-0 items-baseline gap-2">
              {a.owner_name && <span className={a.mine ? "text-activity" : undefined}>{a.mine ? "You" : a.owner_name}</span>}
              {folded &&
                count > 0 &&
                (firstSource && a.item ? (
                  <Tip text={titles}><button
                    type="button"
                    onClick={() => openSources(itemRef(firstSource, a.item!.response_item_id))}
                    aria-label={`${dotLabel}. Open its sources`}
                    className="grid size-4 place-items-center rounded-full focus-visible:focus-ring"
                  >
                    <span className={cn("size-1.5 rounded-full", dotTone)} aria-hidden />
                  </button></Tip>
                ) : (
                  // An answer with notes but nothing to know about it, and no source to open: the dot opens the answer itself.
                  <Tip text={titles}><Link href={a.about[0]?.href ?? edit} aria-label={`${dotLabel}. ${a.about[0] ? capital(a.about[0].kind) : "Open the answer"}`} className="grid size-4 place-items-center rounded-full focus-visible:focus-ring">
                    <span className={cn("size-1.5 rounded-full", dotTone)} aria-hidden />
                  </Link></Tip>
                ))}
              {/* One act on a row, the rest in More (Design, 14 Nov): the mark's act leads, else Edit or Draft. */}
              {canWrite && !editor && !quietAct && (a.item && onEdit ? (
                <button type="button" onClick={onEdit} className={LINK_ALONE}>
                  Edit
                </button>
              ) : (
                (a.item || !start) && <TextLink href={edit}>{a.item ? "Edit" : "Draft"}</TextLink>
              ))}
              {canWrite && !editor && a.item && (
                <DropdownMenu>
                  <DropdownMenuTrigger aria-label={`More for ${a.label}`} render={<Button variant="ghost" size="icon-sm" className="self-center text-muted-foreground data-popup-open:bg-surface-hover" />}>
                    <Ellipsis aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto min-w-44">
                    {quietAct && (onEdit ? <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem> : <DropdownMenuItem render={<Link href={edit} />}>Edit</DropdownMenuItem>)}
                    <DropdownMenuItem onClick={() => openCommentForm({ requirementId: a.requirement_id, responseItemId: a.item!.response_item_id, quote: "" })}>Comment</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </span>
          )}
        </p>}
        {!print && a.answer_only && <p className="text-meta text-muted-foreground">{ANSWER_ONLY_LINE}</p>}
        {/* A waiting change shows its old and new words, and its words now when they moved on, so the answer is not shown twice. */}
        {editor ?? (a.item && !(waiting && mark === "proposed_change") ? (
          // The selection bar acts on one answer's words, and finds the answer by these marks.
          <div data-answer={print ? undefined : a.requirement_id} data-item={print ? undefined : a.item.response_item_id}>
            <AnswerFigures requirementId={a.requirement_id} text={a.item.text} canWrite={canWrite && !print}>
              <AnswerBody
                quiet
                text={print ? stripMarkersKeepLines(a.item.text) : a.item.text}
                responseItemId={a.item.response_item_id}
                sourceSet={print ? null : a.item.sourceSet}
                passages={a.item.passages}
                flagged={print ? [] : notes}
                comments={print ? undefined : marked}
              />
            </AnswerFigures>
          </div>
        ) : (
          (waiting ? null : (start ?? <p className={cn("text-table italic", print ? "text-[color:var(--paper-ink)] opacity-50" : "text-tertiary")}>Not drafted yet</p>))
        ))}
        {!editor && waiting}
      </div>
      {(showMargin || showThreads) && (
        <div className="flex max-w-[68ch] min-w-0 flex-col gap-3 @5xl:mt-6">
          {showMargin && <Margin label={a.label} notes={notes} about={a.about} />}
          {showThreads && <CommentThreads rfpId={rfpId} requirementId={a.requirement_id} label={a.label} threads={threads} canWrite={canWrite} me={me} people={people} />}
        </div>
      )}
    </div>
  );
}

const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** The words' notes first (they are marked in the text), then what to know about the question: the same notes Answers shows. */
function Margin({ label, notes, about }: { label: string; notes: DocumentNote[]; about: AboutNote[] }) {
  return (
    // A group inside the question, not a page landmark repeated once per question.
    <div role="group" aria-label={`Notes on ${label}`} className="flex max-w-[68ch] flex-col gap-2 border-l border-border pl-3 text-meta">
      {notes.map((n, i) => (
        <div key={i} className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-secondary-text">
            <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[n.tone])} aria-hidden />
            {n.label}
          </span>
          <span className="text-pretty text-tertiary">{plainDetail(n.detail)}</span>
        </div>
      ))}
      {about.map((n) => (
        <div key={n.key} className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            <span className={cn("size-1.5 shrink-0 rounded-full", n.urgent ? "bg-foreground" : "bg-tertiary")} aria-hidden />
            <Link href={n.href} className="text-secondary-text underline-offset-2 hover:underline focus-visible:focus-ring">
              {capital(n.kind)}
            </Link>
          </span>
          <span className="line-clamp-4 text-pretty text-tertiary">{n.text}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Opening the dock narrows the page and folds the margin notes, which reflows
 * every answer. The answer at the top of the view stays where the reader had it: its offset is
 * noted as they scroll, and put back whenever the page changes size.
 */
function useReadingPlace() {
  const page = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const article = page.current;
    if (!article) return;
    let place: { id: string; top: number } | null = null;
    const note = () => {
      const top = [...article.querySelectorAll<HTMLElement>("[id^='q-']")].find((el) => el.getBoundingClientRect().bottom > 0);
      place = top ? { id: top.id, top: top.getBoundingClientRect().top } : null;
    };
    const restore = () => {
      const el = place && document.getElementById(place.id);
      if (!place || !el) return;
      const by = el.getBoundingClientRect().top - place.top;
      if (Math.abs(by) < 1) return;
      let box: HTMLElement | null = el.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      (box ?? document.scrollingElement)?.scrollBy({ top: by, behavior: "instant" });
    };
    note();
    const resized = new ResizeObserver(restore);
    resized.observe(article);
    window.addEventListener("scroll", note, { capture: true, passive: true });
    return () => {
      resized.disconnect();
      window.removeEventListener("scroll", note, { capture: true });
    };
  }, []);
  return page;
}

/** The labels' section of the answer before this one in its section, if any. */
function groupBefore(blocks: DocumentSection["blocks"], i: number): string | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const b = blocks[j];
    if (b.kind === "answer") return b.group;
  }
  return undefined;
}

/** D-261: a heading that isn't placed as the others are says so beside its words; As in Word leaves it out or sets it as TSI Heading. */
function PrintTag({ print }: { print: DocumentHeading["print"] }) {
  if (print === "contents") return null;
  return <span className="ml-2 align-baseline font-sans text-meta font-normal text-tertiary">{print === "hidden" ? "Not included" : "Not in the table of contents"}</span>;
}

/** One mark per answer, with no citation numbers (Lite walk, Draft note 6). A blank and a waiting decision read darker. */
function MarkChip({ mark }: { mark: AnswerMark }) {
  const strong = mark === "to_confirm" || mark === "question_changed" || mark === "proposed_change" || mark === "best_guess";
  return <span className={cn("rounded-xs border px-1.5 text-meta", strong ? "border-foreground/40 text-foreground" : "border-border text-tertiary")}>{MARK_WORDS[mark].mark}</span>;
}
