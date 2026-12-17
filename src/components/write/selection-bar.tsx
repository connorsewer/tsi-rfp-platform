"use client";

import type { ChosenTo } from "@/lib/review/sme";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { openAsk } from "@/components/ask/open-ask";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { AskExpertSheet, type AskPrefill } from "@/components/write/answer-acts";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { cn } from "@/lib/utils";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { askExpertLabel, citePrompt, expertPrefill, PASSAGE_ACTS, passageNote, passageOf, type PassageAct } from "@/lib/write/selection";
import { usePlatformKeys } from "@/components/tsi/kbd-hint";
import { Tip } from "@/components/tsi/tip";
import { openCommentForm } from "@/components/write/comment-store";
import { QUOTE_MAX } from "@/lib/comments/limits";
import { clipAtWord } from "@/lib/text/clip";

type Result = { ok: boolean; message: string };
type Act = (formData: FormData) => Promise<ReviewActionResult>;

interface Picked {
  requirementId: string;
  responseItemId: string;
  passage: string;
  /** The selected words whole, spaces folded, for a comment's quote (D-204): never clipped with an ellipsis. */
  words: string;
  /** Where the bar sits: centred over the selection, or under it near the top of the window. */
  x: number;
  y: number;
  below: boolean;
}

export type AnswerExperts = Record<string, { domain: string | null; name: string | null } | null>;

/** The answer a node sits in, as the Document marks it. */
const answerOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[data-answer]") ?? null;

/** The words selected, without citation pills or the screen-reader passages behind them. */
function selectedWords(range: Range): string {
  const frag = range.cloneContents();
  frag.querySelectorAll("[data-cite], .sr-only").forEach((e) => e.remove());
  return frag.textContent ?? "";
}

function pick(): Picked | null {
  const s = window.getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const range = s.getRangeAt(0);
  const host = answerOf(range.startContainer);
  // One answer at a time: an act revises or asks about one answer's words.
  if (!host || host !== answerOf(range.endContainer) || !host.dataset.item) return null;
  const passage = passageOf(selectedWords(range));
  if (!passage) return null;
  const r = range.getBoundingClientRect();
  const below = r.top < 56;
  const words = clipAtWord(selectedWords(range).replace(/\s+/g, " ").trim(), QUOTE_MAX);
  // A narrow window centres the bar, which wraps its buttons rather than running off the edge.
  const x = window.innerWidth < 560 ? window.innerWidth / 2 : Math.min(Math.max(r.left + r.width / 2, 160), window.innerWidth - 160);
  return { requirementId: host.dataset.answer!, responseItemId: host.dataset.item, passage, words, x, y: below ? r.bottom + 8 : r.top - 8, below };
}

/**
 * Writer view W2, part 3. Select words in an answer on the Document and a bar sits over them:
 * Tighten and Our voice write the answer's next version changing just those words (D-115's
 * revise, Undo in the toast), Ask Ryan drafts an expert question about them, Comment opens a
 * comment on them in the margin (D-204), and Cite it and
 * Ask… open Ask with them as context (only while Ask is on, so nobody sees a button that does
 * nothing). The selection stays while a button is pressed.
 */
export function SelectionBar({
  rfpId,
  ask,
  cost,
  experts,
  revise,
  undo,
  domains,
  askTo,
  chosenTo,
  draft,
  link,
}: {
  rfpId: string;
  ask: boolean;
  /** What one revision costs, "about $0.04". */
  cost: string | null;
  experts: AnswerExperts;
  revise: (rfp_id: string, fd: FormData) => Promise<Result & { response_item_id?: string }>;
  undo: (rfp_id: string, response_item_id: string) => Promise<Result>;
  domains: string[];
  askTo: Record<string, string>;
  chosenTo?: ChosenTo;
  draft: Act;
  link: Act;
}) {
  const keys = usePlatformKeys();
  // D-636: expert work is hidden with the team features, so the bar offers no expert question.
  const team = useTeamFeatures();
  const router = useRouter();
  const path = usePathname();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [running, setRunning] = useState<PassageAct | null>(null);
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState<{ prefill: AskPrefill; requirementId: string; responseItemId: string } | null>(null);
  const down = useRef(false);
  const busy = pending || running !== null;
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const read = useCallback(() => {
    // A revision in flight keeps its bar, whatever the selection does meanwhile.
    if (!busyRef.current) setPicked(pick());
  }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.("[data-selection-bar]")) return;
      down.current = true;
      if (!busyRef.current) setPicked(null);
    };
    const onUp = () => {
      down.current = false;
      // After the browser settles the selection a click makes.
      requestAnimationFrame(read);
    };
    const onChange = () => {
      if (!down.current) read();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) setPicked(null);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", read, true);
    window.addEventListener("resize", read);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", read, true);
      window.removeEventListener("resize", read);
    };
  }, [read]);

  const land = () => {
    clearEvidenceCache();
    window.getSelection()?.removeAllRanges();
    setPicked(null);
    router.refresh();
  };

  const runRevise = (act: PassageAct, p: Picked) => {
    setRunning(act);
    start(async () => {
      const fd = new FormData();
      fd.set("requirement_id", p.requirementId);
      fd.set("note", passageNote(act, p.passage));
      const r = await revise(rfpId, fd);
      setRunning(null);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      const revised = r.response_item_id;
      toast(r.message, revised ? { action: { label: "Undo", onClick: () => void undo(rfpId, revised).then((u) => (u.ok ? (toast(u.message), router.refresh()) : toast.error(u.message))) } } : undefined);
      land();
    });
  };

  const expert = picked ? (experts[picked.requirementId] ?? null) : null;
  const view = `${path}${typeof window === "undefined" ? "" : window.location.search}`;

  return (
    <>
      {picked && (
        <div
          role="toolbar"
          aria-label="Selected words"
          data-selection-bar=""
          // Pressing a button keeps the words selected.
          onPointerDown={(e) => e.preventDefault()}
          style={{ left: picked.x, top: picked.y }}
          className={cn(
            "fixed z-50 flex w-max max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-0.5 rounded-md bg-foreground p-[3px] text-meta whitespace-nowrap text-background shadow-overlay",
            picked.below ? "translate-y-0" : "-translate-y-full",
          )}
        >
          {running ? (
            <span role="status" className="px-2.5 py-1">
              {PASSAGE_ACTS[running].running}…
            </span>
          ) : (
            <>
              {(Object.keys(PASSAGE_ACTS) as PassageAct[]).map((act) => (
                <BarButton key={act} title={PASSAGE_ACTS[act].title} disabled={busy} onClick={() => runRevise(act, picked)}>
                  {PASSAGE_ACTS[act].label}
                </BarButton>
              ))}
              {/* The spend shows before the press, not only in a tooltip. */}
              {cost && <span className="px-1.5 tabular-nums opacity-70">{cost}</span>}
              {ask && (
                <BarButton title="Ask finds a source that backs these words." onClick={() => openAsk({ rfp_id: rfpId, view, selection: picked.passage, prompt: citePrompt })}>
                  Cite it
                </BarButton>
              )}
              <Sep />
              {team && (
              <BarButton
                title={expert?.name ? `Draft a question about these words for ${expert.name}. You read it before anything sends.` : "Draft a question about these words for an expert. You read it before anything sends."}
                onClick={() => {
                  setAsking({ prefill: { question: expertPrefill(picked.passage), domain: expert?.domain ?? null }, requirementId: picked.requirementId, responseItemId: picked.responseItemId });
                  setPicked(null);
                }}
              >
                {askExpertLabel(expert?.name ?? null)}
              </BarButton>
              )}
              <BarButton
                title="Comment on these words. The comment sits beside them in the margin until someone resolves it."
                onClick={() => {
                  openCommentForm({ requirementId: picked.requirementId, responseItemId: picked.responseItemId, quote: picked.words });
                  window.getSelection()?.removeAllRanges();
                  setPicked(null);
                }}
              >
                Comment
              </BarButton>
              {ask && (
                <>
                  <Sep />
                  <BarButton title={keys("Ask about these words (⌘J)")} onClick={() => openAsk({ rfp_id: rfpId, view, selection: picked.passage })}>
                    Ask…
                  </BarButton>
                </>
              )}
            </>
          )}
        </div>
      )}
      <AskExpertSheet
        rfpId={rfpId}
        prefill={asking?.prefill ?? null}
        onClose={() => setAsking(null)}
        domains={domains}
        askTo={askTo}
        chosenTo={chosenTo}
        fields={asking ? { requirement_id: asking.requirementId, response_item_id: asking.responseItemId } : {}}
        action={draft}
        link={link}
      />
    </>
  );
}

function BarButton({ children, title, disabled, onClick }: { children: React.ReactNode; title: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Tip text={title}><button type="button" disabled={disabled} onClick={onClick} className="flex items-center rounded-sm px-2.5 py-1 hover:bg-background/15 focus-visible:focus-ring disabled:opacity-50">
      {children}
    </button></Tip>
  );
}

const Sep = () => <span aria-hidden className="mx-0.5 my-1 w-px self-stretch bg-background/30" />;
