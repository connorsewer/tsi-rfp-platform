"use client";

import type { ChosenTo } from "@/lib/review/sme";
import { Card } from "@/components/tsi/card";
import Link from "@/components/ui/link";
import { ChevronDown, History, Hourglass, MessageCircleQuestion, Pencil, PenLine, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { setQuestionWords } from "@/components/extract/question-print";
import { QUESTION_PRINT_ACTS } from "@/lib/extract/question-print-words";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { EmptyState } from "@/components/tsi/empty-state";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import type { EditorFigures } from "@/components/exhibits/editor-pictures";
import { hasFigures } from "@/lib/exhibits/figures";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { FIX_MARKED_HEADING, plainText } from "@/lib/text/rich";
import { useDiscardConfirm } from "@/components/tsi/discard-confirm";
import { cn } from "@/lib/utils";
import { usePaletteActs } from "@/components/shell/palette-context";
import { useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { useKeys } from "@/components/shell/keymap";
import { useHeld, useUndo } from "@/components/shell/undo";
import { focusWhenReady } from "@/components/shell/focus";
import { citationAtoms, stripMarkers, type MarkTone } from "./citations";
import { editorMarks } from "./answer-body";
import { ExpertDue, useUsualDueDay } from "./expert-due";
import { LinkBox } from "./link-box";
import { useEmailOn } from "@/components/shell/email-provider";
import { ReviewLinkForm } from "./review-link-form";
import { Spinner } from "@/components/ui/spinner";
import { Segmented } from "@/components/tsi/sub-nav";
import { Recorder } from "@/components/shell/signed-in";
import { Morph } from "@/components/tsi/morph";
import { DRAFTER_WORDS_LINE } from "@/lib/draft/authorship-words";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";
import { TextLink, LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { AddToAskItem } from "@/components/ask/add-to-ask";
import { TieAnExhibit } from "@/components/exhibits/answer-exhibits";
import { PutAPicture } from "@/components/exhibits/put-picture";
import type { QuestionOption } from "@/components/exhibits/requirement-find";
import type { ExhibitView } from "@/lib/exhibits/read";
import { RedraftConfirm } from "./redraft-confirm";
import { NextUndrafted } from "./write-split";
import { SavedFirstNotice, type SavedFirstShown } from "./saved-first-notice";
import { sameWords } from "@/lib/write/saved-first-parts";
import { sendingNow } from "@/components/shell/update-notice";
import { isApprovedStatus } from "@/lib/review/approved";
import { Optional } from "@/components/tsi/form-field";

/** "1,240 characters of 1,000": over the limit it is an error, so it carries the icon (DESIGN.md Color). */
function Count({ count, limit }: { count: number; limit: number | null }) {
  const words = `${count.toLocaleString()} characters${limit ? ` of ${limit.toLocaleString()}` : ""}`;
  return limit !== null && count > limit ? <FormError inline quiet>{words}</FormError> : <>{words}</>;
}

/**
 * A single letter that spends money asks once: the first press says what the second
 * does, and the second within a few seconds does it. The buttons act on one click.
 */
function usePressTwice(ms = 4000) {
  const [armed, setArmed] = useState<{ key: string; at: number } | null>(null);
  return useCallback(
    (key: string, prompt: string, act: () => void) => {
      if (armed && armed.key === key && Date.now() - armed.at < ms) {
        setArmed(null);
        act();
        return;
      }
      setArmed({ key, at: Date.now() });
      toast(prompt, { id: `press-twice-${key}`, duration: ms });
    },
    [armed, ms],
  );
}

type Mode = "idle" | "edit" | "sendback" | "approve" | "without";
type Act = (formData: FormData) => Promise<ReviewActionResult>;

/** What the Ask an expert sheet opens with: the page already knows the gap and the area. */
export interface AskPrefill {
  question?: string;
  domain?: string | null;
}

interface ActsState {
  mode: Mode;
  setMode: (m: Mode) => void;
  text: string;
  setText: (t: string, headingProblem?: string | null) => void;
  /** D-425: why a heading in the editor would not keep, or null; Save refuses with it. */
  headingProblem: string | null;
  original: string;
  /** The open Ask an expert sheet's prefill, or null while it's closed. */
  asking: AskPrefill | null;
  ask: (p?: AskPrefill) => void;
  closeAsk: () => void;
  /** Words to start from: added under the answer in the editor, or the first version's text. */
  seed: string | null;
  startFrom: (words: string) => void;
  clearSeed: () => void;
  /** What Esc typed in the answer editor does: the bar sets it to its Cancel. */
  editorEscapeRef: React.RefObject<(() => void) | null>;
  /**
   * D-430. The version the editor opened, kept in the editor's own state while editing, never taken from the newest
   * page props: Save sends it, and the server refuses it when someone saved since.
   */
  base: { response_item_id: string; text: string } | null;
  /** D-430. Someone saved first while this person was editing: their words stay, and the notice says who and which version. */
  savedFirst: SavedFirstShown | null;
  setSavedFirst: (s: SavedFirstShown | null) => void;
  /** D-430. A save of these words is on its way: the tab's return does not read the page again until it settles. */
  savingRef: React.RefObject<boolean>;
}

const ActsContext = createContext<ActsState | null>(null);
export const useActs = () => {
  const ctx = useContext(ActsContext);
  if (!ctx) throw new Error("Write acts need an ActsProvider.");
  return ctx;
};
/** The acts where an answer page holds them, else null: a block shown on the Document page too reads this. */
export const useActsIfAny = () => useContext(ActsContext);

/** Leaving this answer means another question, another version, or another page. */
function leavesAnswer(to: URL) {
  const here = new URL(window.location.href);
  return to.pathname !== here.pathname || ["requirement", "version"].some((k) => to.searchParams.get(k) !== here.searchParams.get(k));
}

/**
 * Edit mode is shared by the body (which becomes a textarea) and the bar (which becomes Save).
 * The page keys it by answer, and an unsaved edit asks before the page moves on.
 */
export function ActsProvider({
  text,
  domain = null,
  shown = null,
  latest = null,
  children,
}: {
  text: string;
  domain?: string | null;
  /** The version on screen, which an edit opens from. */
  shown?: { response_item_id: string } | null;
  /** D-430. The newest version as the page last read it: who saved it, when, and its words. */
  latest?: SavedFirstShown | null;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("idle");
  const [draft, setDraft] = useState(text);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<AskPrefill | null>(null);
  const [seed, setSeed] = useState<string | null>(null);
  const editorEscapeRef = useRef<(() => void) | null>(null);
  const savingRef = useRef(false);
  // D-430: the version an edit opened. It follows the page while nobody edits, and holds still while someone does.
  const [base, setBase] = useState<{ response_item_id: string; text: string } | null>(shown ? { response_item_id: shown.response_item_id, text } : null);
  const [savedFirst, setSavedFirst] = useState<SavedFirstShown | null>(null);
  // A new version or a different answer resets the editor, unless it holds words not yet saved (D-430): those stay,
  // and the notice says someone saved first. Words that already match the newer version need no notice.
  const [seen, setSeen] = useState(text);
  if (seen !== text) {
    setSeen(text);
    const editing = mode === "edit";
    const unsaved = editing && draft !== (base?.text ?? seen);
    if (unsaved && !(latest && sameWords(draft, latest.words))) {
      if (latest && latest.response_item_id !== base?.response_item_id) setSavedFirst(latest);
    } else {
      setDraft(text);
      setHeadingProblem(null);
      setSavedFirst(null);
      setBase(shown ? { response_item_id: shown.response_item_id, text } : null);
      setMode(editing ? "edit" : "idle");
    }
  }
  // An edit starting opens from the version on screen; leaving it lets the page lead again.
  const changeMode = useCallback(
    (m: Mode) => {
      if (m === "edit" && mode !== "edit") setBase(shown ? { response_item_id: shown.response_item_id, text } : null);
      if (m !== "edit") setSavedFirst(null);
      setMode(m);
    },
    [mode, shown, text],
  );
  // D-430: coming back to the tab during an edit reads the page once, so a version saved in another tab shows before
  // Save is pressed. Never while a save is on its way, nor while Signet sends a change again or holds one (D-387).
  useEffect(() => {
    if (mode !== "edit") return;
    const back = () => {
      if (document.visibilityState !== "visible" || savingRef.current || sendingNow()) return;
      router.refresh();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [mode, router]);
  useUnsavedGuard(mode === "edit" && draft !== text, "Discard your changes to this answer?", leavesAnswer);
  const value = useMemo<ActsState>(
    () => ({
      mode,
      setMode: changeMode,
      text: draft,
      setText: (t, problem = null) => {
        setDraft(t);
        setHeadingProblem(problem);
      },
      headingProblem,
      original: text,
      asking,
      ask: (p) => setAsking({ domain, ...p }),
      closeAsk: () => setAsking(null),
      seed,
      startFrom: (words) => {
        if (text) {
          setDraft((d) => `${(mode === "edit" ? d : text).trimEnd()}\n\n${words.trim()}`);
          changeMode("edit");
        } else setSeed(words.trim());
      },
      clearSeed: () => setSeed(null),
      editorEscapeRef,
      base,
      savedFirst,
      setSavedFirst,
      savingRef,
    }),
    [mode, changeMode, draft, headingProblem, text, asking, seed, domain, base, savedFirst],
  );
  return <ActsContext.Provider value={value}>{children}</ActsContext.Provider>;
}

/** The body, or the editor while editing: formatting, and citations as pills that stay whole (D-060). */
export function EditableBody({
  children,
  characterLimit,
  sourceSet,
  figures,
  flagged,
}: {
  children: React.ReactNode;
  characterLimit: number | null;
  sourceSet?: ReadonlyArray<{ content_item_id: string; rank: number }> | null;
  /** D-233: the answer's graphics, blocks the editor moves but can't type into. */
  figures?: EditorFigures;
  /** The checks' marks the body shows, kept on the words while they are edited. */
  flagged?: ReadonlyArray<{ phrase: string; tone: MarkTone; detail?: string }>;
}) {
  const { mode, text, setText, editorEscapeRef, savedFirst, base } = useActs();
  const atoms = useMemo(() => citationAtoms(sourceSet), [sourceSet]);
  const marks = useMemo(() => editorMarks(flagged), [flagged]);
  if (mode !== "edit") return <>{children}</>;
  const count = stripMarkers(plainText(text)).length;
  return (
    <div data-answer-editor className="flex flex-col gap-1.5" onKeyDown={(e) => onEditorEscape(e, editorEscapeRef.current)}>
      {savedFirst && <SavedFirstNotice first={savedFirst} opened={base?.text ?? ""} />}
      <RichTextEditor ariaLabel="Answer text" autoFocus value={text} onChange={setText} atoms={atoms} figures={figures} marks={marks} contentClassName="min-h-80 font-reading text-reading" />
      <p className="text-meta tabular-nums text-tertiary">
        <Count count={count} limit={characterLimit} />. Citations move and delete as one piece{hasFigures(text) ? "; drag a graphic to move it" : ""}.
      </p>
    </div>
  );
}

/**
 * The editor claims Esc for itself (it selects the parent node), so the
 * keymap never sees it. Esc typed in an answer editor still cancels, from the editor's wrapper.
 */
function onEditorEscape(e: React.KeyboardEvent, cancel: (() => void) | null | undefined) {
  if (e.key === "Escape" && e.nativeEvent.defaultPrevented && (e.target as HTMLElement).isContentEditable) cancel?.();
}

/** A text field outside the answer's act area (the bar and the editor): ⌘↵ there isn't the bar's. */
function typingElsewhere(e: KeyboardEvent, bar: HTMLElement | null) {
  const t = e.target as HTMLElement | null;
  if (!t?.tagName) return false;
  const field = t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
  return field && !bar?.contains(t) && !t.closest("[data-answer-editor]");
}

function useAct(onDone?: () => void) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    (act: Act, fields: Record<string, string>, onFail?: (message: string, result: ReviewActionResult) => void, onOk?: (result: ReviewActionResult) => void) => {
      setError(null);
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      start(async () => {
        const result = await act(fd);
        if (!result.ok) {
          setError(result.message);
          onFail?.(result.message, result);
          return;
        }
        toast(result.message);
        clearEvidenceCache();
        // A saved edit is the new latest version: drop a pinned ?version=.
        const url = new URL(window.location.href);
        if (url.searchParams.has("version")) {
          url.searchParams.delete("version");
          router.replace(`${url.pathname}?${url.searchParams}`, { scroll: false });
        }
        if (onOk) onOk(result);
        else router.refresh();
        onDone?.();
      });
    },
    [router, onDone],
  );
  return { run, pending, error, setError };
}

export interface OverriddenFlag {
  claim_text: string;
  verdict: "blocked" | "red";
  label: string;
}

export interface ActionBarProps {
  rfpId: string;
  responseItemId: string;
  requirementId: string;
  label?: string;
  version: number;
  latestVersion: number;
  status: string;
  /** Blocked and red flags on this version: approving means overriding each by name. */
  overrides: OverriddenFlag[];
  domains: string[];
  /** Who a question in each subject area goes to today. */
  askTo?: Record<string, string>;
  /** D-537: who a question goes to on each row whose expert a person chose; null when that choice names nobody. */
  chosenTo?: ChosenTo;
  /** Where approving moves on to, the next answer in the filter that needs a read. */
  nextHref?: string | null;
  approve: Act;
  save: Act;
  /** An older version whose words differ from the latest's can come back as the next version. */
  restore?: Act;
  restorable?: boolean;
  /** The latest version is approved, so restoring an older one clears that approval. */
  latestApproved?: boolean;
  sendBack: Act;
  askExpert: Act;
  /** Approves a drafted question and makes its link. */
  linkQuestion: Act;
  /**
   * Signet Lite B5: the expert questions already sent for this answer and not answered, and the act that approves
   * without their input and closes them with the person's reason. Left out, or none open: no such link.
   */
  withoutExpert?: { act: Act; asks: Array<{ id: string; name: string }> };
  runChecks: (rfp_id: string, response_item_id: string) => Promise<{ ok: boolean; message: string }>;
  /** The checks are reading this version in the background. */
  checkingNow?: boolean;
  /** The checks have read this version. They start by themselves after every draft and edit, so
   * Run checks is only offered while they haven't. */
  checked?: boolean;
  /** The version about to be approved is the drafter's words, unchanged. */
  drafterWords?: boolean;
  /** D-018: reviewers who can get a review link, and the bound action that makes one. */
  people?: Array<{ id: string; name: string; department: string | null }>;
  createLink?: (input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => Promise<{ ok: boolean; message: string; path?: string; expires_at?: string }>;
  /**
   * Upload-to-draft P3: "quiet" draws Approve and Edit at normal weight, so the one dark button on Draft's focus card
   * is the answer's own next step. Default "approve": Answers' look.
   */
  lead?: "approve" | "quiet";
  /**
   * Upload-to-draft P3 (Design MUST 2, 3): a change to the answer waits on the card above the bar. Its block has the
   * one Edit and the one Reject, so the bar hides Edit answer (and E) and moves Send back into More.
   */
  changeWaiting?: boolean;
  /** P3 (Design MUST 2): the card shows the answer's edit as its own step (Fill the blank, Read again); the bar hides Edit answer. E still edits. */
  editShown?: boolean;
  /** The answer's other acts, in More above the bar's own: each opens its own dialog, or downloads. */
  extras?: {
    redraft?: { cost: string | null; run: (rfp_id: string, requirement_id?: string) => Promise<{ ok: boolean; message: string }> };
    tie?: { req: QuestionOption; others: ExhibitView[]; questions: QuestionOption[] };
    graphic?: { text: string };
    wordHref?: string;
    /** D-342: whether the question's words are included above its answer in the Word response, and the act that changes it. */
    questionWords?: { print: boolean; set: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }> };
  };
}

/**
 * WO-UI-08. The sticky bar under the answer: every act on it is a named human act
 * recorded as the signed-in person. Nothing approves from the list, and nothing is rejected
 * for the person: flags inform, the override reason says why it ships anyway.
 */
/** Key hints give way before the buttons do: below 768 px the bar keeps one row of labels. */
const HINT = "@max-3xl/acts:hidden";
const WIDE = "@max-xl/acts:hidden";
const NARROW = "hidden @max-xl/acts:inline-flex";

export function ActionBar(props: ActionBarProps) {
  const { rfpId, responseItemId, version, latestVersion, status, overrides, nextHref, extras } = props;
  const { mode, setMode, text, original, headingProblem, asking, ask, closeAsk, editorEscapeRef, base, savedFirst, setSavedFirst, savingRef } = useActs();
  // The dialog of the act picked from More, opened outside the menu so it stays when the menu closes.
  const [extra, setExtra] = useState<"redraft" | "tie" | "graphic" | null>(null);
  const [reason, setReason] = useState("");
  // Save stays live; pressed with nothing changed, it says so until there's something to save.
  const [early, setEarly] = useState(false);
  const idle = useCallback(() => {
    setMode("idle");
    setReason("");
    setEarly(false);
  }, [setMode]);
  const act = useAct(idle);
  // D-430: the tab's return waits while a save is on its way.
  useEffect(() => {
    savingRef.current = act.pending;
  }, [act.pending, savingRef]);
  const { hold } = useUndo();
  const [starting, startChecks] = useTransition();
  const checking = starting || !!props.checkingNow;
  // The background checks just landed: the evidence panel re-reads the new verdicts.
  const checkingNow = !!props.checkingNow;
  const wasChecking = useRef(checkingNow);
  useEffect(() => {
    if (wasChecking.current && !checkingNow) clearEvidenceCache();
    wasChecking.current = checkingNow;
  }, [checkingNow]);
  const router = useRouter();

  // An approval held for Undo reads as approved here too (D-100).
  const heldApproval = useHeld(`approve:${props.requirementId}`);
  const quiet = props.lead === "quiet";
  const changeWaiting = !!props.changeWaiting;
  const approved = isApprovedStatus(status) || heldApproval;
  const isLatest = version === latestVersion;
  const canApprove = !approved && isLatest;
  // An older version is read, not edited. Its one act is to come back as the next version.
  const canRestore = !isLatest && !!props.restorable && !!props.restore;
  const dirty = text !== original;
  // A blocked claim can't be approved over. It comes out of the text first.
  const blocked = overrides.filter((f) => f.verdict === "blocked");
  const contradicted = overrides.filter((f) => f.verdict === "red");
  const mustEdit = canApprove && blocked.length > 0;
  const blockedLine = `${blocked.map((f) => `“${f.claim_text.replace(/[.\s]+$/, "")}”`).join(", ")} cannot go to the buyer. Edit ${blocked.length === 1 ? "it" : "them"} out, then approve the new version.`;

  const twice = usePressTwice();
  const runChecks = useCallback(() => {
    startChecks(async () => {
      const result = await props.runChecks(rfpId, responseItemId);
      if (result.ok) toast(result.message);
      else toast.error(result.message);
      clearEvidenceCache();
      router.refresh();
    });
  }, [props, rfpId, responseItemId, router]);

  const approve = useCallback(() => {
    if (!canApprove) return;
    if (blocked.length > 0) {
      toast.error(blockedLine);
      return;
    }
    if (contradicted.length > 0 && mode !== "approve") {
      act.setError(null);
      setMode("approve");
      return;
    }
    // D-100: with a next answer to read, the approval is held for Undo and
    // the next answer opens at once. The server still reads the text for blocked claims; a refusal
    // comes back as a toast whose Open returns here.
    if (nextHref) {
      const fd = new FormData();
      fd.set("response_item_id", responseItemId);
      fd.set("override_reason", reason.trim());
      const approveNow = props.approve;
      hold({
        key: `approve:${props.requirementId}`,
        message: `Approved ${props.label ?? "the answer"}`,
        back: `${window.location.pathname}${window.location.search}`,
        commit: () => approveNow(fd),
        onCommitted: clearEvidenceCache,
      });
      idle();
      router.push(nextHref, { scroll: false });
      // Focus rule 1: on the next answer's row, so J, K and ⌘↵ carry on from there.
      const next = new URL(nextHref, window.location.href).searchParams.get("requirement");
      focusWhenReady(() => document.querySelector<HTMLElement>(`[data-rid="${next}"][aria-current=page]`));
      return;
    }
    // The last answer to read: approving stays here, so it is written now and the bar shows the result.
    act.run(props.approve, { response_item_id: responseItemId, override_reason: reason.trim() }, (m) => /blocked/i.test(m) && setMode("idle"));
  }, [canApprove, blocked.length, blockedLine, contradicted.length, mode, reason, act, props.approve, props.label, props.requirementId, responseItemId, setMode, nextHref, router, hold, idle]);

  // Signet Lite B5: approve, and close the questions sent for it, with the person's reason. Held 6 s with Undo (D-522),
  // as Approve is: nothing reaches the expert's link until it is written. Send back is the way back after that.
  const withoutExpert = props.withoutExpert;
  const approveWithout = useCallback(() => {
    if (!withoutExpert) return;
    const fd = new FormData();
    fd.set("response_item_id", responseItemId);
    fd.set("reason", reason.trim());
    fd.set("sme_question_ids", withoutExpert.asks.map((a) => a.id).join(","));
    const run = withoutExpert.act;
    hold({
      key: `approve:${props.requirementId}`,
      message: `Approved without ${expertNames(withoutExpert.asks)}\u2019s input`,
      back: `${window.location.pathname}${window.location.search}`,
      commit: () => run(fd),
      onCommitted: () => {
        clearEvidenceCache();
        router.refresh();
      },
    });
    idle();
  }, [withoutExpert, reason, responseItemId, hold, props.requirementId, router, idle]);

  // Approve needs the checks on these exact words. Until they have read this version, the
  // one button is "Check and approve": it starts the checks (or waits on the ones running) and
  // approves when they land. Flags they find stop it there, as a press of Approve would.
  const needsChecks = canApprove && !props.checked;
  const versionKey = `${responseItemId}:${latestVersion}`;
  // The version waiting to be approved: a ref fires the approval once; the state shows the wait.
  const approveAfter = useRef<string | null>(null);
  const [waitingOn, setWaitingOn] = useState<string | null>(null);
  const checkAndApprove = useCallback(() => {
    approveAfter.current = versionKey;
    setWaitingOn(versionKey);
    if (!checking) runChecks();
  }, [versionKey, checking, runChecks]);
  useEffect(() => {
    const key = approveAfter.current;
    if (!key || checking || !props.checked) return;
    approveAfter.current = null;
    if (key === versionKey && mode === "idle") approve();
  }, [checking, props.checked, versionKey, mode, approve]);
  const primary = needsChecks ? checkAndApprove : approve;

  // Send back stays live; pressed with no reason, the field says what it needs (as Approve's reason does).
  const sendBack = useCallback(() => {
    if (!reason.trim()) return act.setError("Say what is missing first; the drafter reads it.");
    act.run(props.sendBack, { response_item_id: responseItemId, reason });
  }, [reason, act, props.sendBack, responseItemId]);

  const save = useCallback(() => {
    // D-425: a heading that would come back as words is refused before anything else; the edits stay.
    if (headingProblem) return act.setError(FIX_MARKED_HEADING);
    if (!dirty && !savedFirst) return setEarly(true);
    // D-430: the version the editor opened, or the newer one the notice showed; never the page's newest props.
    const from = savedFirst?.response_item_id ?? base?.response_item_id ?? responseItemId;
    act.run(props.save, { response_item_id: from, response_text: text }, (_m, r) => {
      if (!r.saved_first) return;
      act.setError(null);
      // The typed words already are the newer version's: nothing to tell, and nothing to save.
      if (sameWords(text, r.saved_first.words)) {
        idle();
        router.refresh();
        return;
      }
      setSavedFirst(r.saved_first);
      // The page catches up (version picker, history) while the words and the notice stay; the editor keeps its base.
      router.refresh();
    });
  }, [headingProblem, dirty, savedFirst, base, act, props.save, responseItemId, text, setSavedFirst, idle, router]);

  const restore = useCallback(() => {
    if (canRestore) act.run(props.restore!, { response_item_id: responseItemId });
  }, [canRestore, act, props.restore, responseItemId]);

  const discard = useDiscardConfirm();
  // Leaving the editor puts focus back on Edit answer, not on the page's top.
  const editRef = useRef<HTMLButtonElement>(null);
  const leave = useCallback(async () => {
    // D-430: someone saved first; Cancel drops the words and reads the page again.
    const behind = mode === "edit" && savedFirst;
    if (behind && !(await discard.ask(`Discard your words and show version ${savedFirst.version}?`))) return;
    if (!behind && mode === "edit" && dirty && !(await discard.ask("Discard your changes to this answer?"))) return;
    act.setError(null);
    const wasEditing = mode === "edit";
    idle();
    if (behind) router.refresh();
    if (wasEditing) requestAnimationFrame(() => editRef.current?.focus());
  }, [mode, dirty, savedFirst, act, idle, discard, router]);

  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    editorEscapeRef.current = () => void leave();
    return () => {
      editorEscapeRef.current = null;
    };
  }, [editorEscapeRef, leave]);

  useKeys(
    [
      {
        keys: "mod+enter",
        label: mode === "edit" ? "Save the new version" : mode === "sendback" ? "Send back" : needsChecks ? "Check and approve the answer" : "Approve the answer",
        enabled: mode !== "idle" || canApprove,
        run: (e) => {
          if (typingElsewhere(e, barRef.current)) return false;
          if (mode === "edit") save();
          else if (mode === "sendback") sendBack();
          else if (mode === "idle") primary();
          else approve();
        },
      },
      { keys: "escape", moves: true, label: mode === "edit" ? "Stop editing" : "Cancel", enabled: mode !== "idle", run: () => void leave() },
      { keys: "e", moves: true, label: "Edit the answer", enabled: mode === "idle" && isLatest && !changeWaiting, run: () => setMode("edit") },
      // P3 (Code): A is the approve path only, the same function, state and sentence as the button; a blocked claim says why.
      {
        keys: "a",
        label: needsChecks ? "Check and approve the answer" : "Approve the answer",
        enabled: mode === "idle" && canApprove,
        run: () => (mustEdit ? void toast.error(blockedLine) : primary()),
      },
      {
        keys: "c",
        label: "Run the checks (press twice)",
        enabled: mode === "idle" && !checking && !props.checked,
        run: () => twice("c", "Press C again to run the checks on this answer.", runChecks),
      },
    ],
    { group: "Draft › Answers" },
  );

  const nextVersion = (savedFirst?.version ?? latestVersion) + 1;
  const overrideCount = contradicted.length;

  usePaletteActs(
    mode !== "idle"
      ? []
      : [
          ...(canApprove && !mustEdit ? [{ id: "approve", label: needsChecks ? "Check and approve answer" : overrideCount > 0 ? `Approve answer over ${overrideCount} ${overrideCount === 1 ? "flag" : "flags"}` : "Approve answer", shortcut: "⌘↵", run: primary }] : []),
          ...(isLatest && !changeWaiting ? [{ id: "edit", label: "Edit answer", shortcut: "E", run: () => setMode("edit") }] : []),
          ...(canRestore ? [{ id: "restore", label: `Restore version ${version}`, run: restore }] : []),
          ...(!checking && !props.checked ? [{ id: "checks", label: "Run checks", shortcut: "C", run: runChecks }] : []),
          ...(!approved && isLatest ? [{ id: "sendback", label: "Send back", run: () => (act.setError(null), setMode("sendback")) }] : []),
          { id: "ask", label: "Ask an expert", run: () => ask() },
        ],
  );

  return (
    <div ref={barRef} className="@container/acts sticky bottom-0 z-10 border-t border-border bg-surface">
      {discard.dialog}
      {mode === "sendback" && (
        <InlineForm
          label="What is missing"
          hint="The answer goes back to drafting; nothing is deleted."
          value={reason}
          onChange={setReason}
          error={act.error}
        />
      )}
      {mode === "approve" && (
        <div className="border-b border-border px-6 py-3">
          <p className="text-table font-semibold">
            {overrideCount > 0
              ? `Approving version ${version} overrides ${overrideCount === 1 ? "this flag" : `these ${overrideCount} flags`}:`
              : `Approving version ${version} overrides what the checks found in its text.`}
          </p>
          <ul className="mt-1.5 flex flex-col gap-1 text-table text-muted-foreground">
            {contradicted.map((f, i) => (
              <li key={i} className="flex gap-2">
                <span className="shrink-0 text-gov-contradicts">{f.label}</span>
                <span className="min-w-0 truncate" title={f.claim_text}>
                  &ldquo;{f.claim_text}&rdquo;
                </span>
              </li>
            ))}
          </ul>
          <InlineForm bare optional label="Why this can go to the buyer as written" value={reason} onChange={setReason} error={act.error} />
        </div>
      )}
      {mode === "without" && withoutExpert && (
        <InlineForm
          optional
          label={`Why it can be approved without ${expertNames(withoutExpert.asks)}’s input`}
          hint={`${withoutExpert.asks.length === 1 ? "The question to them closes" : "Their questions close"}, and their link says it is no longer needed. Send back opens ${withoutExpert.asks.length === 1 ? "it" : "them"} again.`}
          value={reason}
          onChange={setReason}
          error={act.error}
        />
      )}
      {mode === "edit" && (act.error || (early && !dirty)) && (
        <FormError className="border-b border-border px-6 py-2">
          {act.error ?? "Change the words first."}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-2 px-6 py-2.5 @max-xl/acts:px-4">
        {mode === "idle" && (
          <>
            {!approved && isLatest && !changeWaiting && (
              <Button variant="outline" onClick={() => (act.setError(null), setMode("sendback"))} className={WIDE}>
                <Undo2 aria-hidden />
                Send back
              </Button>
            )}
            {/* The checks run by themselves and Ask an expert is an override, so both live in More.
                Run checks shows only while the checks haven't read this version. On a phone Send
                back folds into More too, so the bar keeps one row. The two triggers swap by the
                bar's width; the menus open in a portal. */}
            {[false, true].map((narrow) => (
              <DropdownMenu key={narrow ? "narrow" : "wide"}>
                <DropdownMenuTrigger render={<Button variant="outline" className={narrow ? NARROW : WIDE} />}>
                  More
                  <ChevronDown aria-hidden />
                </DropdownMenuTrigger>
                {/* The menu scrolls when it is taller than the room above the bar; each row is 44 px to a touch. */}
                <DropdownMenuContent align="start" side="top" className="min-w-48 [&_[role=menuitem]]:pointer-coarse:min-h-11">
                  {extras?.redraft && isLatest && <DropdownMenuItem onClick={() => setExtra("redraft")}>Redraft{extras.redraft.cost ? ` (${extras.redraft.cost})` : ""}</DropdownMenuItem>}
                  {extras?.tie && <DropdownMenuItem onClick={() => setExtra("tie")}>Tie an exhibit</DropdownMenuItem>}
                  {extras?.graphic && isLatest && <DropdownMenuItem onClick={() => setExtra("graphic")}>Put a picture in</DropdownMenuItem>}
                  {extras?.wordHref && (
                    <DropdownMenuItem render={<a href={extras.wordHref} download />}>Word copy</DropdownMenuItem>
                  )}
                  {extras?.questionWords && (
                    <DropdownMenuItem onClick={() => setQuestionWords(rfpId, props.requirementId, !extras.questionWords!.print, extras.questionWords!.set, router)}>
                      {extras.questionWords.print ? QUESTION_PRINT_ACTS.off : QUESTION_PRINT_ACTS.on}
                    </DropdownMenuItem>
                  )}
                  {extras && Object.keys(extras).length > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuItem onClick={() => ask()}>Ask an expert</DropdownMenuItem>
                  {(narrow || changeWaiting) && !approved && isLatest && (
                    <DropdownMenuItem onClick={() => (act.setError(null), setMode("sendback"))}>Send back</DropdownMenuItem>
                  )}
                  {!props.checked && (
                    <DropdownMenuItem disabled={checking} onClick={runChecks}>
                      {checking ? "Checking now" : "Run checks"}
                    </DropdownMenuItem>
                  )}
                  <AddToAskItem pin={{ kind: "question", id: props.requirementId, label: props.label ?? "This question" }} />
                </DropdownMenuContent>
              </DropdownMenu>
            ))}
            {/* On a narrow bar the link moves to the end of the answer, so the bar keeps one row. */}
            <NextUndrafted className={WIDE} />
            <span className="flex-1" />
            {act.error && (
              <FormError className="max-w-sm">
                {act.error}
              </FormError>
            )}
            {mustEdit && (
              <p id="blocked-line" className="max-w-md text-table text-pretty text-muted-foreground @max-xl/acts:order-first @max-xl/acts:w-full @max-xl/acts:max-w-none">
                {blockedLine}
              </p>
            )}
            {canApprove && !mustEdit && props.drafterWords && (
              <p className="max-w-md text-table text-pretty text-muted-foreground @max-xl/acts:order-first @max-xl/acts:w-full @max-xl/acts:max-w-none">{DRAFTER_WORDS_LINE}</p>
            )}
            {isLatest && !changeWaiting && !props.editShown && (
              <Tip text={approved ? `Edit · E. Change the words yourself. Saving writes version ${nextVersion} and clears this approval.` : `Edit · E. Change the words yourself. Saving writes version ${nextVersion}.`}><Button
                ref={editRef}
                variant={canApprove && !mustEdit || quiet ? "outline" : "default"}
                onClick={() => setMode("edit")}
                aria-describedby={mustEdit ? "blocked-line" : undefined}
              >
                <Pencil aria-hidden />
                Edit answer
              </Button></Tip>
            )}
            {canRestore && (
              <Tip text={`Saves these words as version ${nextVersion}${props.latestApproved ? " and clears the approval on the latest" : ""}. Every version stays.`}><Button
                onClick={restore}
                pending={act.pending}
              >
                {!act.pending && <History aria-hidden />}
                Restore this version
              </Button></Tip>
            )}
            {canApprove && !mustEdit && (
              <Tip text={needsChecks ? (checking ? "The checks are reading this version. It is approved when they finish." : "Runs the checks on this version, then approves it.") : undefined}><Button
                variant={quiet ? "outline" : "default"}
                onClick={primary}
                pending={act.pending || (needsChecks && waitingOn === versionKey && checking)}
              >
                <Morph>{needsChecks ? "Check and approve" : overrideCount > 0 ? `Approve over ${overrideCount} ${overrideCount === 1 ? "flag" : "flags"}` : "Approve answer"}</Morph>
                {/* DESIGN rule 11: a key is drawn only on the page's one primary submit. Draft's focus card names A in its keys line. */}
                {!props.lead && <KbdHint className={HINT} onDark>⌘↵</KbdHint>}
              </Button></Tip>
            )}
            {canApprove && !mustEdit && !needsChecks && !!withoutExpert?.asks.length && (
              // Signet Lite B5 (Design): a quiet link beside the one primary, only while a sent question waits.
              <Button variant="link" className="w-full justify-end px-0 @max-xl/acts:justify-start" onClick={() => (act.setError(null), setMode("without"))}>
                Approve without expert input
              </Button>
            )}
          </>
        )}
        {mode === "edit" && (
          <>
            {savedFirst ? (
              <span className="flex-1" />
            ) : (
              <p className="min-w-0 flex-1 text-table text-muted-foreground">
                Saving writes version {nextVersion}
                {approved ? " and clears the approval" : ""}. The old version stays.
              </p>
            )}
            <Button variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button onClick={save} pending={act.pending}>
              Save as version {nextVersion}
              <KbdHint className={HINT} onDark>⌘↵</KbdHint>
            </Button>
          </>
        )}
        {mode === "sendback" && (
          <>
            <span className="flex-1" />
            <Button variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button
              onClick={sendBack}
              pending={act.pending}
            >
              Send back
            </Button>
          </>
        )}
        {mode === "without" && withoutExpert && (
          <>
            {/* On a phone the long button keeps the row; who records it is the same signed-in person. */}
            <p className="min-w-0 flex-1 text-table text-muted-foreground @max-xl/acts:hidden">Recorded as <Recorder fallback="Nikki Parker" />.</p>
            <span className="hidden flex-1 @max-xl/acts:block" />
            <Button variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button onClick={approveWithout} pending={act.pending}>
              Approve without {expertNames(withoutExpert.asks)}&rsquo;s input
            </Button>
          </>
        )}
        {mode === "approve" && (
          <>
            <p className="min-w-0 flex-1 text-table text-muted-foreground">Recorded as <Recorder fallback="Nikki Parker" />.</p>
            <Button variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button onClick={approve} pending={act.pending}>
              {overrideCount > 0 ? `Approve over ${overrideCount} ${overrideCount === 1 ? "flag" : "flags"}` : "Approve"}
              <KbdHint className={HINT} onDark>⌘↵</KbdHint>
            </Button>
          </>
        )}
      </div>
      {extras?.redraft && (
        <RedraftConfirm rfpId={rfpId} requirementId={props.requirementId} label={props.label ?? "this answer"} version={latestVersion} cost={extras.redraft.cost} run={extras.redraft.run} open={extra === "redraft"} onOpenChange={(open) => setExtra(open ? "redraft" : null)} />
      )}
      {extras?.tie && <TieAnExhibit rfpId={rfpId} req={extras.tie.req} others={extras.tie.others} questions={extras.tie.questions} open={extra === "tie"} onOpenChange={(open) => setExtra(open ? "tie" : null)} />}
      {extras?.graphic && (
        <PutAPicture rfpId={rfpId} requirementId={props.requirementId} label={props.label ?? "this question"} text={extras.graphic.text} open={extra === "graphic"} onOpenChange={(open) => setExtra(open ? "graphic" : null)} />
      )}
      <AskExpertSheet
        rfpId={rfpId}
        link={props.linkQuestion}
        prefill={asking}
        onClose={closeAsk}
        askTo={props.askTo}
        chosenTo={props.chosenTo}
        domains={props.domains}
        fields={{ response_item_id: responseItemId, requirement_id: props.requirementId }}
        action={props.askExpert}
        reviewLink={props.createLink && props.people ? <ReviewLinkForm people={props.people} version={version} create={props.createLink} /> : undefined}
      />
    </div>
  );
}

/** "Xena Patel", "Xena Patel and Wyn Okafor": each person asked, once. */
function expertNames(asks: Array<{ name: string }>): string {
  return [...new Set(asks.map((a) => a.name))].join(" and ");
}

function InlineForm({
  label: text,
  hint,
  value,
  onChange,
  error,
  bare,
  optional,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  bare?: boolean;
  /** D-545: a reason that only goes on the record is never required. */
  optional?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn("flex flex-col gap-1.5", bare ? "mt-3" : "border-b border-border px-6 py-3")}>
      <label htmlFor={id} className="text-table">
        {text}
        {optional && <Optional />}
      </label>
      <Textarea id={id} autoFocus required={!optional} value={value} onChange={(e) => onChange(e.target.value)} className="min-h-16" aria-describedby={`${id}-hint`} />
      {error ? (
        <FormError id={`${id}-hint`} className="text-meta">
          {error}
        </FormError>
      ) : (
        <p id={`${id}-hint`} className="text-meta text-tertiary">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Undefined while nobody chose the row's expert; else who it goes to and the area it files under. */
const chosenFor = (chosenTo: ChosenTo | undefined, requirement_id: string | undefined) => (requirement_id && chosenTo?.[requirement_id]) || undefined;

/** Who the drafted question goes to, as the act routes it (`recipientFor`): the chosen expert first. */
function GoesTo({ chosen, routed }: { chosen: string | null | undefined; routed: string | undefined }) {
  const words = chosen ? `Goes to ${chosen}, the expert chosen for this question.` : chosen === null ? "No person is chosen as the expert for this question. You choose who to ask before it is sent." : routed ? `Goes to ${routed}.` : null;
  return words && <p className="text-meta text-muted-foreground">{words}</p>;
}

/** The SME draft form. Dispatch approval lives in Write › Expert questions; nothing sends. */
export function AskExpertSheet({
  rfpId,
  prefill,
  onClose,
  domains,
  askTo,
  chosenTo,
  fields,
  action,
  link,
  reviewLink,
  requirements,
}: {
  rfpId: string;
  /** Null while closed; opening fills what the page already knows. */
  prefill: AskPrefill | null;
  onClose: () => void;
  domains: string[];
  askTo?: Record<string, string>;
  /** D-537: a row whose expert a person chose goes to that expert, whatever the subject area. */
  chosenTo?: ChosenTo;
  fields: Record<string, string>;
  action: Act;
  /** Approves the drafted question and makes the expert's link. */
  link: Act;
  reviewLink?: React.ReactNode;
  /** Asked from Expert questions, not from an answer, the sheet asks which question it is about. */
  requirements?: Array<{ id: string; label: string; main?: boolean }>;
}) {
  const router = useRouter();
  const open = prefill !== null;
  const [question, setQuestion] = useState("");
  const [domain, setDomain] = useState("");
  const [requirement, setRequirement] = useState("");
  // The questions and gates first; every row (a heading, an instruction) stays one press away.
  const [everyRow, setEveryRow] = useState(false);
  const mainRows = requirements?.filter((r) => r.main !== false) ?? [];
  const someHidden = !!requirements && mainRows.length > 0 && mainRows.length < requirements.length;
  const shownRows = !requirements ? [] : everyRow || !someHidden ? requirements : mainRows;
  const [drafted, setDrafted] = useState<NonNullable<ReviewActionResult["question"]> | null>(null);
  const [made, setMade] = useState<{ path: string; expires_at?: string; emailed_to?: string | null } | null>(null);
  const [shown, setShown] = useState<AskPrefill | null>(null);
  // D-300: when the expert's answer is due, picked as the link is made.
  const usualDue = useUsualDueDay();
  const [due, setDue] = useState("");
  // One form at a time. A question for a subject area's owner, or a review of the whole answer by a person you pick.
  const [kind, setKind] = useState<"question" | "review">("question");
  if (prefill !== shown) {
    setShown(prefill);
    if (prefill) {
      if (prefill.question) setQuestion(prefill.question);
      if (prefill.domain && domains.includes(prefill.domain)) setDomain(prefill.domain);
    }
  }
  const close = () => {
    onClose();
    setKind("question");
    if (drafted) {
      setQuestion("");
      setDomain("");
      setRequirement("");
      setDrafted(null);
      setMade(null);
      setDue("");
    }
  };
  const act = useAct();
  const linking = useAct();
  const emailOn = useEmailOn();
  const qid = useId();
  const did = useId();
  const rid = useId();
  // D-537: a question with a chosen expert goes to them whatever the area, so the area is optional
  // when the row has its own to file under; a row that maps to no area still needs one named.
  const chosen = chosenFor(chosenTo, fields.requirement_id ?? requirement);
  const areaOptional = !!chosen?.area;
  const missing = requirements && !requirement ? "Choose the question first." : !question.trim() ? "Write the question first." : !domain && !areaOptional ? "Choose a subject area first." : null;
  const who = drafted?.to ? (/\(([^)]+)\)/.exec(drafted.to)?.[1].trim().split(/\s+/)[0] ?? drafted.to.split(/\s+/)[0]) : null;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && close()}>
      <SheetContent side="right" className="gap-0 overflow-y-auto p-0">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle>Ask an expert</SheetTitle>
          <SheetDescription className="text-table">
            {kind === "review"
              ? `Make a link a person opens to review this answer on any device. ${emailOn ? "Signet emails it to them." : "Nothing sends: you paste the link."}`
              : `AI writes the question for the expert. You read it, then make a link the expert answers from on any device. ${emailOn ? "Signet emails them the question and the link." : "Nothing sends: you paste the link."}`}
          </SheetDescription>
        </SheetHeader>
        {reviewLink && !drafted && (
          <Segmented
            label="What to ask for"
            wide
            className="mx-5 mt-4 flex w-auto"
            value={kind}
            onValueChange={setKind}
            options={[
              { value: "question", label: "A question" },
              { value: "review", label: "A review of the answer" },
            ]}
          />
        )}
        {kind === "review" && reviewLink && !drafted ? (
          <section aria-label="Ask for a review" className="px-5 py-4">
            <p className="mb-3 text-table text-muted-foreground">
              They open this answer on any device without a login, and record their review under their own name.
            </p>
            {reviewLink}
          </section>
        ) : drafted ? (
          <section aria-label="The drafted question" className="flex flex-col gap-4 px-5 py-4">
            <div className="flex flex-col gap-1.5">
              <p className="text-meta text-muted-foreground">{drafted.to ? `For ${drafted.to}` : "Nobody is saved for this subject area yet"}</p>
              <p className="text-table font-semibold text-pretty">{drafted.subject}</p>
              <p className="text-table leading-5 whitespace-pre-wrap text-pretty">{drafted.body}</p>
            </div>
            {made && who ? (
              <LinkBox path={made.path} expiresAt={made.expires_at} who={who} emailedTo={made.emailed_to} desk />
            ) : drafted.to ? (
              <>
              <ExpertDue value={due || usualDue} onChange={setDue} />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  pending={linking.pending}
                  onClick={() =>
                    linking.run(link, { sme_question_id: drafted.id, due: due || usualDue }, undefined, (r) => {
                      if (r.path) setMade({ path: r.path, expires_at: r.expires_at, emailed_to: r.emailed_to });
                      router.refresh();
                    })
                  }
                >
                  Approve and make link for {who}
                </Button>
                <Button variant="ghost" onClick={close}>
                  Later
                </Button>
              </div>
              </>
            ) : (
              <p className="text-table text-muted-foreground">
                Choose who to ask in{" "}
                <TextLink inline href={`/rfps/${rfpId}/review?q=${drafted.id}`}>
                  Expert questions
                </TextLink>
                , then make the link there.
              </p>
            )}
            {linking.error && (
              <FormError>
                {linking.error}
              </FormError>
            )}
            {!made && drafted.to && <p className="text-meta text-tertiary">Later leaves it in Expert questions, waiting for your approval.</p>}
            {made && (
              <Button variant="outline" className="self-start" onClick={close}>
                Done
              </Button>
            )}
          </section>
        ) : (
          <form
            className="flex flex-col gap-4 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (missing || act.pending) return;
              act.run(action, { ...fields, ...(requirements ? { requirement_id: requirement } : {}), open_question: question, ...(domain ? { domain } : {}) }, undefined, (r) => {
                if (r.question) setDrafted(r.question);
                else close();
                router.refresh();
              });
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !act.pending) {
                e.preventDefault();
                e.currentTarget.requestSubmit();
              }
            }}
          >
            {requirements && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={rid} className="text-table">
                  Question
                </label>
                <ChoiceSelect id={rid} value={requirement} onValueChange={setRequirement} placeholder="Choose the question" options={shownRows.map((r) => ({ value: r.id, label: r.label }))} />
                {someHidden && (
                  <p className="text-meta">
                    <button type="button" onClick={() => setEveryRow(!everyRow)} className={LINK_INLINE}>
                      {everyRow ? "Show questions and gates only" : `Show every row (${requirements.length.toLocaleString("en-US")})`}
                    </button>
                  </p>
                )}
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={qid} className="text-table">
                What do you need to know?
              </label>
              <Textarea id={qid} value={question} onChange={(e) => setQuestion(e.target.value)} className="min-h-24" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={did} className="text-table">
                {areaOptional ? "Subject area (optional)" : "Subject area"}
              </label>
              {domains.length || chosen ? (
                <ChoiceSelect id={did} value={domain} onValueChange={setDomain} placeholder="Choose a subject area" options={domains.map((d) => ({ value: d, label: label(d) }))} />
              ) : (
                // A question goes to a subject area's owner; with none on file there is nobody to ask yet.
                <p id={did} className="text-table text-pretty text-muted-foreground">
                  No subject area has an owner yet, so there is nobody to route this to.{" "}
                  <TextLink inline href="/settings/people">
                    Add owners in People
                  </TextLink>
                  {reviewLink ? (
                    <>
                      , or{" "}
                      <button type="button" onClick={() => setKind("review")} className={LINK_INLINE}>
                        ask a person to review the answer
                      </button>
                      .
                    </>
                  ) : (
                    "."
                  )}
                </p>
              )}
              <GoesTo chosen={chosen ? chosen.to : undefined} routed={domain ? askTo?.[domain] : undefined} />
            </div>
            {act.error && (
              <FormError>
                {act.error}
              </FormError>
            )}
            <div className="flex items-center gap-3">
              <SubmitButton missing={missing} pending={act.pending} keys={null} primary={false}>
                Draft question
              </SubmitButton>
            </div>
          </form>
        )}
      </SheetContent>
    </Sheet>
  );
}

const DECLINED_ASK = "The library has nothing that answers this question. What should our answer say?";

/**
 * Not drafted yet: one draft, with its cost, and D as the key. When drafting already found
 * nothing, the block says so with the saved reason, and asking an expert leads.
 */
export function DraftThisAnswer({
  rfpId,
  requirementId,
  costLine,
  run,
  domains,
  askTo,
  chosenTo,
  askExpert,
  linkQuestion,
  write,
  edit,
  characterLimit,
  declined,
  held,
  heldWords = false,
  heldList = false,
}: {
  rfpId: string;
  requirementId: string;
  costLine: string | null;
  run: (rfp_id: string, requirement_id?: string) => Promise<{ ok: boolean; message: string }>;
  domains: string[];
  askTo?: Record<string, string>;
  chosenTo?: ChosenTo;
  askExpert: Act;
  linkQuestion: Act;
  /** Saves the person's own words as version 1. */
  write: Act;
  /** D-430: saves them on top of a version someone else wrote first. */
  edit?: Act;
  characterLimit: number | null;
  /** The saved decline, in words: why drafting stopped and when. */
  declined?: string | null;
  /** D-196: the file whose requirements list waits on a person's confirm; drafting waits with it. */
  held?: string | null;
  /** It waits on a person checking its scanned words against the page, not on the list. */
  heldWords?: boolean;
  heldList?: boolean;
}) {
  const router = useRouter();
  const { asking, ask, closeAsk, seed, clearSeed } = useActs();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [writingOwn, setWriting] = useState(false);
  const writing = writingOwn || seed !== null;
  const twice = usePressTwice();
  const draft = useCallback(() => {
    start(async () => {
      const r = await run(rfpId, requirementId);
      setResult(r);
      if (r.ok) toast(r.message);
      router.refresh();
    });
  }, [run, rfpId, requirementId, router]);
  const askNow = useCallback(() => ask(declined ? { question: DECLINED_ASK } : undefined), [ask, declined]);

  usePaletteActs(
    pending || writing
      ? []
      : [
          ...(held ? [] : [{ id: "draft", label: declined ? "Draft this answer again" : "Draft this answer", shortcut: "D", run: draft }]),
          { id: "write", label: "Write it yourself", shortcut: "W", run: () => setWriting(true) },
          { id: "ask", label: "Ask an expert", run: askNow },
        ],
  );

  useKeys(
    [
      {
        keys: "d",
        label: declined ? "Draft this answer again (press twice)" : "Draft this answer (press twice)",
        enabled: !pending && !writing && !held,
        run: () => twice("d", `Press D again to draft this answer${declined ? " again" : ""}.${costLine ? ` ${costLine}` : ""}`, draft),
      },
      { keys: "w", moves: true, label: "Write it yourself", enabled: !pending && !writing, run: () => setWriting(true) },
    ],
    { group: "Draft › Answers" },
  );

  // Ask an expert stays open to the acts row's link while the person writes their own.
  const sheet = <AskExpertSheet rfpId={rfpId} prefill={asking} onClose={closeAsk} domains={domains} askTo={askTo} chosenTo={chosenTo} fields={{ requirement_id: requirementId }} action={askExpert} link={linkQuestion} />;
  if (writing)
    return (
      <>
      <WriteYourself
        key={seed ?? ""}
        initial={seed ?? ""}
        requirementId={requirementId}
        characterLimit={characterLimit}
        write={write}
        edit={edit}
        onCancel={() => {
          setWriting(false);
          clearSeed();
          // The editor leaves; focus goes back to the button that opened it, never to <body>.
          focusWhenReady(() => document.querySelector<HTMLElement>(`[data-write-own="${CSS.escape(requirementId)}"]`));
        }}
      />
      {sheet}
      </>
    );

  const busy = (
    <p role="status" className="mt-4 inline-flex items-center gap-2 text-table text-activity">
      <Spinner className="size-4" />
      Drafting: retrieving sources, then writing
    </p>
  );

  // D-196: the question waits on a confirmed list, so Draft isn't offered; a person can still write it or ask.
  if (held)
    return (
      <div>
        <EmptyState icon={Hourglass}
          variant="panel"
          className="py-6"
          title={heldWords ? (heldList ? "Drafting waits until this row\u2019s words are checked and its list is confirmed" : "Drafting waits until this row\u2019s words are checked against the scan") : "Drafting waits on the requirements list"}
          body={heldWords ? `This question was read from a scanned page of ${held}. It is drafted once someone checks its words against the page${heldList ? " and confirms that file's list" : ""}. You can still write it yourself or ask an expert.` : `This question was read from ${held}. It is drafted once someone confirms that file's list against the RFP. You can still write it yourself or ask an expert.`}
          // Drafting is held, so there is no primary: the way to the blocker, then writing it yourself. Ask an expert is the acts row's link.
          action={
            <Button variant="outline" render={<Link href={heldWords ? `/rfps/${rfpId}/requirements?req=${encodeURIComponent(requirementId)}` : `/rfps/${rfpId}/requirements`} />} nativeButton={false}>
              {heldWords ? "Check the words on Requirements" : "Confirm the list on Requirements"}
            </Button>
          }
          secondary={
            <Tip text="Write it yourself · W">
              <Button variant="outline" data-write-own={requirementId} onClick={() => setWriting(true)}>
                <Pencil aria-hidden />
                Write it yourself
              </Button>
            </Tip>
          }
        />
        {sheet}
      </div>
    );

  if (declined)
    return (
      <Card as="div" className="bg-surface-subtle" bodyClassName="px-6 py-6">
        <p className="text-title-sm font-semibold">The library has nothing that answers this</p>
        <p className="mt-1 max-w-xl text-table text-pretty text-muted-foreground">{declined}</p>
        {pending ? (
          busy
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button onClick={askNow}>
              <MessageCircleQuestion aria-hidden />
              Ask an expert
            </Button>
            <Tip text="Write it yourself · W">
              <Button variant="outline" data-write-own={requirementId} onClick={() => setWriting(true)}>
                <Pencil aria-hidden />
                Write it yourself
              </Button>
            </Tip>
            <Button variant="ghost" onClick={draft}>
              Draft again
            </Button>
          </div>
        )}
        {/* What Draft again spends shows before the press, never only in a tooltip. */}
        {costLine && !pending && <p className="mt-2 text-meta text-tertiary">{costLine}</p>}
        {sheet}
      </Card>
    );

  return (
    <div>
      {/* Design sweep: the shared empty state, unboxed and left-aligned. */}
      <EmptyState icon={PenLine}
        variant="panel"
        className="py-6"
        title="No draft yet."
        // Rule 10: Draft this answer is the primary and Write it yourself the one secondary; Ask an expert is the acts row's link.
        action={
          pending ? (
            busy
          ) : (
            <Tip text="Draft this answer · D">
              <Button onClick={draft}>Draft this answer</Button>
            </Tip>
          )
        }
        secondary={
          !pending && (
            <Tip text="Write it yourself · W">
              <Button variant="outline" data-write-own={requirementId} onClick={() => setWriting(true)}>
                <Pencil aria-hidden />
                Write it yourself
              </Button>
            </Tip>
          )
        }
      />
      {costLine && !pending && <p className="-mt-4 text-meta text-tertiary">{costLine}</p>}
      {result && !result.ok && (
        <FormError className="mt-3 max-w-md">
          {result.message}
        </FormError>
      )}
      {sheet}
    </div>
  );
}

/**
 * Ask an expert on a question with no draft yet, as a quiet link in the question's acts row beside Ask
 * the buyer and Comment (rule 10: the empty state keeps Draft this answer and Write it yourself). It opens
 * the same sheet the empty state holds.
 */
export function AskExpertLink() {
  const { ask } = useActs();
  return (
    <button type="button" onClick={() => ask()} className={LINK_ALONE}>
      Ask an expert
    </button>
  );
}

/** The editor for a first version nobody drafted: same textarea as Edit answer, saved as version 1. */
function WriteYourself({
  initial,
  requirementId,
  characterLimit,
  write,
  edit,
  onCancel,
}: {
  initial: string;
  requirementId: string;
  characterLimit: number | null;
  write: Act;
  /** D-430: saves these words on top of a version someone else wrote first, as the next version. */
  edit?: Act;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [text, setText] = useState(initial);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  // D-430: the drafter or another tab wrote version 1 while this person was writing. Their words stay.
  const [savedFirst, setSavedFirst] = useState<SavedFirstShown | null>(null);
  const act = useAct();
  const id = useId();
  const onRefused = useCallback(
    (_m: string, r: ReviewActionResult) => {
      if (!r.saved_first) return;
      act.setError(null);
      if (sameWords(text, r.saved_first.words)) return router.refresh();
      setSavedFirst(r.saved_first);
    },
    [act, text, router],
  );
  const save = useCallback(() => {
    if (!text.trim() || act.pending) return;
    if (headingProblem) return act.setError(FIX_MARKED_HEADING);
    if (savedFirst && edit) return act.run(edit, { response_item_id: savedFirst.response_item_id, response_text: text }, onRefused);
    act.run(write, { requirement_id: requirementId, response_text: text }, onRefused);
  }, [text, headingProblem, act, write, edit, savedFirst, requirementId, onRefused]);
  const discard = useDiscardConfirm();
  const cancel = useCallback(async () => {
    if (savedFirst) {
      if (!(await discard.ask(`Discard your words and show version ${savedFirst.version}?`))) return;
      onCancel();
      return router.refresh();
    }
    if (text.trim() && !(await discard.ask("Discard what you wrote?"))) return;
    onCancel();
  }, [text, onCancel, discard, savedFirst, router]);
  const next = savedFirst ? savedFirst.version + 1 : 1;

  const formRef = useRef<HTMLFormElement>(null);
  useKeys(
    [
      { keys: "mod+enter", label: `Save as version ${next}`, run: () => formRef.current?.requestSubmit() },
      { keys: "escape", moves: true, label: "Stop writing", run: () => void cancel() },
    ],
    { layer: "page", within: formRef, group: "Draft › Answers" },
  );
  useUnsavedGuard(!!text.trim(), "Discard what you wrote?", leavesAnswer);

  const count = plainText(text).length;
  return (
    // The form is the card's body: the shared Card draws the edge, the form keeps its keys and guard.
    <Card as="div" bodyClassName="px-6 pt-4 pb-5">
    <form
      ref={formRef}
      aria-label="Your answer"
      onKeyDown={(e) => onEditorEscape(e, () => void cancel())}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {discard.dialog}
      {savedFirst && <SavedFirstNotice first={savedFirst} opened="" writing />}
      <label id={id} className={cn("mb-2 block text-table text-muted-foreground", savedFirst && "mt-3")}>
        Your answer, saved as version {next} under your name
      </label>
      <RichTextEditor
        ariaLabelledBy={id}
        autoFocus
        value={text}
        onChange={(md, problem) => {
          setText(md);
          setHeadingProblem(problem);
        }}
      />
      <p className="mt-1.5 text-meta tabular-nums text-tertiary">
        <Count count={count} limit={characterLimit} />. Checks run on it like any draft; it cites no library source unless you add one later.
      </p>
      {act.error && (
        <FormError className="mt-2">
          {act.error}
        </FormError>
      )}
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <SubmitButton missing={text.trim() ? null : "Write the answer first."} pending={act.pending} primary={false} hintClassName="order-first">
          Save as version {next}
        </SubmitButton>
      </div>
    </form>
    </Card>
  );
}
