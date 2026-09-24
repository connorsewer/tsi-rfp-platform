"use client";

import { LoaderCircle, MessageCircleQuestion, Pencil, RefreshCw, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { label } from "@/components/rfp/labels";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { plainText } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { usePaletteActs } from "@/components/shell/palette-context";
import { overlayOpen, useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { citationAtoms, stripMarkers } from "./citations";
import { ReviewLinkForm } from "./review-link-form";

/**
 * Audit A-10. A single letter that spends money asks once: the first press says what the second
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

type Mode = "idle" | "edit" | "sendback" | "approve";
type Act = (formData: FormData) => Promise<ReviewActionResult>;

interface ActsState {
  mode: Mode;
  setMode: (m: Mode) => void;
  text: string;
  setText: (t: string) => void;
  original: string;
}

const ActsContext = createContext<ActsState | null>(null);
const useActs = () => {
  const ctx = useContext(ActsContext);
  if (!ctx) throw new Error("Write acts need an ActsProvider.");
  return ctx;
};

/** Leaving this answer means another question, another version, or another page. */
function leavesAnswer(to: URL) {
  const here = new URL(window.location.href);
  return to.pathname !== here.pathname || ["requirement", "version"].some((k) => to.searchParams.get(k) !== here.searchParams.get(k));
}

/**
 * Edit mode is shared by the body (which becomes a textarea) and the bar (which becomes Save).
 * The page keys it by answer (audit IX-25), and an unsaved edit asks before the page moves on.
 */
export function ActsProvider({ text, children }: { text: string; children: React.ReactNode }) {
  const [mode, setMode] = useState<Mode>("idle");
  const [draft, setDraft] = useState(text);
  // A new version or a different answer resets the editor.
  const [seen, setSeen] = useState(text);
  if (seen !== text) {
    setSeen(text);
    setDraft(text);
    setMode("idle");
  }
  useUnsavedGuard(mode === "edit" && draft !== text, "Discard your changes to this answer?", leavesAnswer);
  const value = useMemo(() => ({ mode, setMode, text: draft, setText: setDraft, original: text }), [mode, draft, text]);
  return <ActsContext.Provider value={value}>{children}</ActsContext.Provider>;
}

/** The body, or the editor while editing: formatting, and citations as pills that stay whole (D-060). */
export function EditableBody({
  children,
  characterLimit,
  sourceSet,
}: {
  children: React.ReactNode;
  characterLimit: number | null;
  sourceSet?: ReadonlyArray<{ content_item_id: string; rank: number }> | null;
}) {
  const { mode, text, setText } = useActs();
  const atoms = useMemo(() => citationAtoms(sourceSet), [sourceSet]);
  if (mode !== "edit") return <>{children}</>;
  const count = stripMarkers(plainText(text)).length;
  return (
    <div className="flex flex-col gap-1.5">
      <RichTextEditor ariaLabel="Answer text" autoFocus value={text} onChange={setText} atoms={atoms} />
      <p className={cn("text-xs tabular-nums", characterLimit !== null && count > characterLimit ? "text-gov-contradicts" : "text-tertiary")}>
        {count.toLocaleString()} characters
        {characterLimit ? ` of ${characterLimit.toLocaleString()}` : ""}. Citations move and delete as one piece.
      </p>
    </div>
  );
}

function typing(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest("[role=dialog]"));
}

function useAct(onDone?: () => void) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    (act: Act, fields: Record<string, string>, onFail?: (message: string) => void) => {
      setError(null);
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      start(async () => {
        const result = await act(fd);
        if (!result.ok) {
          setError(result.message);
          onFail?.(result.message);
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
        router.refresh();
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
  version: number;
  latestVersion: number;
  status: string;
  /** Blocked and red flags on this version: approving means overriding each by name. */
  overrides: OverriddenFlag[];
  domains: string[];
  approve: Act;
  save: Act;
  sendBack: Act;
  askExpert: Act;
  runChecks: (rfp_id: string, response_item_id: string) => Promise<{ ok: boolean; message: string }>;
  /** D-018: reviewers who can get a review link, and the bound action that makes one. */
  people?: Array<{ id: string; name: string; department: string | null }>;
  createLink?: (input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => Promise<{ ok: boolean; message: string; path?: string; expires_at?: string }>;
}

/**
 * WO-UI-08. The sticky bar under the answer: every act on it is a named human act
 * recorded as Nikki Parker. Nothing approves from the list, and nothing is rejected
 * for the person: flags inform, the override reason says why it ships anyway.
 */
export function ActionBar(props: ActionBarProps) {
  const { rfpId, responseItemId, version, latestVersion, status, overrides } = props;
  const { mode, setMode, text, original } = useActs();
  const [askOpen, setAskOpen] = useState(false);
  const [reason, setReason] = useState("");
  const idle = useCallback(() => {
    setMode("idle");
    setReason("");
  }, [setMode]);
  const act = useAct(idle);
  const [checking, startChecks] = useTransition();
  const router = useRouter();

  const approved = status === "approved" || status === "final";
  const isLatest = version === latestVersion;
  const canApprove = !approved && isLatest;
  const dirty = text !== original;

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
    if (overrides.length > 0 && mode !== "approve") {
      act.setError(null);
      setMode("approve");
      return;
    }
    if (mode === "approve" && !reason.trim()) {
      act.setError("Say why this can ship as written. The reason is kept with the approval.");
      return;
    }
    // The server reads the text for blocked claims too; a refusal opens the reason field.
    act.run(props.approve, { response_item_id: responseItemId, override_reason: reason.trim() }, (m) => /blocked/i.test(m) && setMode("approve"));
  }, [canApprove, overrides.length, mode, reason, act, props.approve, responseItemId, setMode]);

  const save = useCallback(() => {
    if (!dirty) return idle();
    act.run(props.save, { response_item_id: responseItemId, response_text: text });
  }, [dirty, idle, act, props.save, responseItemId, text]);

  const leave = useCallback(() => {
    if (mode === "edit" && dirty && !window.confirm("Discard your changes to this answer?")) return;
    act.setError(null);
    idle();
  }, [mode, dirty, act, idle]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Audit IX-09: ⌘↵ and Esc typed in the Ask an expert sheet or the palette stay there.
      if (e.defaultPrevented || overlayOpen()) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "Enter") {
        if (mode === "edit") {
          e.preventDefault();
          save();
        } else if (mode === "sendback") {
          e.preventDefault();
          act.run(props.sendBack, { response_item_id: responseItemId, reason });
        } else if (canApprove) {
          e.preventDefault();
          approve();
        }
        return;
      }
      if (e.key === "Escape" && mode !== "idle") {
        e.preventDefault();
        leave();
        return;
      }
      if (mod || e.altKey || typing(e.target)) return;
      if (e.key.toLowerCase() === "e" && mode === "idle") {
        e.preventDefault();
        setMode("edit");
      } else if (e.key.toLowerCase() === "c" && mode === "idle" && !checking) {
        e.preventDefault();
        twice("c", "Press C again to run the checks on this answer.", runChecks);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, save, approve, canApprove, leave, setMode, runChecks, checking, act, props.sendBack, responseItemId, reason, twice]);

  const nextVersion = latestVersion + 1;
  const overrideCount = overrides.length;

  usePaletteActs(
    mode !== "idle"
      ? []
      : [
          ...(canApprove ? [{ id: "approve", label: overrideCount > 0 ? `Approve answer over ${overrideCount} ${overrideCount === 1 ? "flag" : "flags"}` : "Approve answer", shortcut: "⌘↵", run: approve }] : []),
          { id: "edit", label: "Edit answer", shortcut: "E", run: () => setMode("edit") },
          ...(!checking ? [{ id: "checks", label: "Run checks", shortcut: "C", run: runChecks }] : []),
          ...(!approved ? [{ id: "sendback", label: "Send back to drafting", run: () => (act.setError(null), setMode("sendback")) }] : []),
          { id: "ask", label: "Ask an expert", run: () => setAskOpen(true) },
        ],
  );

  return (
    <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85">
      {mode === "sendback" && (
        <InlineForm
          label="What's missing"
          hint="The drafter reads this reason. The answer goes back to drafting; nothing is deleted."
          value={reason}
          onChange={setReason}
          error={act.error}
        />
      )}
      {mode === "approve" && (
        <div className="border-b border-border px-6 py-3">
          <p className="text-[13px] font-medium">
            {overrideCount > 0
              ? `Approving version ${version} overrides ${overrideCount === 1 ? "this flag" : `these ${overrideCount} flags`}:`
              : `Approving version ${version} overrides what the checks found in its text.`}
          </p>
          <ul className="mt-1.5 flex flex-col gap-1 text-[13px] text-muted-foreground">
            {overrides.map((f, i) => (
              <li key={i} className="flex gap-2">
                <span className={cn("shrink-0 font-medium", f.verdict === "blocked" ? "text-foreground" : "text-gov-contradicts")}>{f.label}</span>
                <span className="min-w-0 truncate" title={f.claim_text}>
                  &ldquo;{f.claim_text}&rdquo;
                </span>
              </li>
            ))}
          </ul>
          <InlineForm bare label="Why this can ship as written" value={reason} onChange={setReason} error={act.error} />
        </div>
      )}
      {mode === "edit" && act.error && (
        <p role="alert" className="border-b border-border px-6 py-2 text-[13px] text-gov-contradicts">
          {act.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 px-6 py-2.5">
        {mode === "idle" && (
          <>
            <Button variant="outline" onClick={() => setAskOpen(true)}>
              <MessageCircleQuestion aria-hidden />
              Ask an expert
            </Button>
            {!approved && (
              <Button variant="outline" onClick={() => (act.setError(null), setMode("sendback"))}>
                <Undo2 aria-hidden />
                Send back
              </Button>
            )}
            <Button variant="outline" onClick={runChecks} disabled={checking} aria-busy={checking}>
              {checking ? <LoaderCircle aria-hidden className="animate-spin" /> : <RefreshCw aria-hidden />}
              {checking ? "Checking claims" : "Run checks"}
              {!checking && <KbdHint>C</KbdHint>}
            </Button>
            <span className="flex-1" />
            {act.error && (
              <p role="alert" className="max-w-sm text-[13px] text-gov-contradicts">
                {act.error}
              </p>
            )}
            <Button
              variant={canApprove ? "outline" : "default"}
              onClick={() => setMode("edit")}
              title={approved ? `Saving writes version ${nextVersion} and clears this approval.` : `Saving writes version ${nextVersion}.`}
            >
              <Pencil aria-hidden />
              Edit answer
              <KbdHint onDark={!canApprove}>E</KbdHint>
            </Button>
            {canApprove && (
              <Button onClick={approve} disabled={act.pending} aria-busy={act.pending}>
                {act.pending && <LoaderCircle aria-hidden className="animate-spin" />}
                {overrideCount > 0 ? `Approve over ${overrideCount} ${overrideCount === 1 ? "flag" : "flags"}` : "Approve answer"}
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
            )}
          </>
        )}
        {mode === "edit" && (
          <>
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
              Saving writes version {nextVersion}
              {approved ? " and clears the approval" : ""}. The old version stays.
            </p>
            <Button variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button onClick={save} disabled={act.pending || !dirty} aria-busy={act.pending}>
              {act.pending && <LoaderCircle aria-hidden className="animate-spin" />}
              Save as version {nextVersion}
              <KbdHint onDark>⌘↵</KbdHint>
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
              onClick={() => act.run(props.sendBack, { response_item_id: responseItemId, reason })}
              disabled={act.pending || !reason.trim()}
              aria-busy={act.pending}
            >
              Send back
            </Button>
          </>
        )}
        {mode === "approve" && (
          <>
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Recorded as Nikki Parker, with the reason.</p>
            <Button variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button onClick={approve} disabled={act.pending || !reason.trim()} aria-busy={act.pending}>
              {act.pending && <LoaderCircle aria-hidden className="animate-spin" />}
              {overrideCount > 0 ? `Approve over ${overrideCount} ${overrideCount === 1 ? "flag" : "flags"}` : "Approve with this reason"}
              <KbdHint onDark>⌘↵</KbdHint>
            </Button>
          </>
        )}
      </div>
      <AskExpertSheet
        open={askOpen}
        onOpenChange={setAskOpen}
        domains={props.domains}
        fields={{ response_item_id: responseItemId, requirement_id: props.requirementId }}
        action={props.askExpert}
        reviewLink={props.createLink && props.people ? <ReviewLinkForm people={props.people} version={version} create={props.createLink} /> : undefined}
      />
    </div>
  );
}

function InlineForm({
  label: text,
  hint,
  value,
  onChange,
  error,
  bare,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  bare?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn("flex flex-col gap-1.5", bare ? "mt-3" : "border-b border-border px-6 py-3")}>
      <label htmlFor={id} className="text-[13px] font-medium">
        {text}
      </label>
      <Textarea id={id} autoFocus required value={value} onChange={(e) => onChange(e.target.value)} className="min-h-16" aria-describedby={`${id}-hint`} />
      <p id={`${id}-hint`} role={error ? "alert" : undefined} className={cn("text-xs", error ? "text-gov-contradicts" : "text-tertiary")}>
        {error ?? hint}
      </p>
    </div>
  );
}

/** The SME draft form. Dispatch approval lives in Write › SME questions; nothing sends. */
export function AskExpertSheet({
  open,
  onOpenChange,
  domains,
  fields,
  action,
  reviewLink,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  domains: string[];
  fields: Record<string, string>;
  action: Act;
  reviewLink?: React.ReactNode;
}) {
  const [question, setQuestion] = useState("");
  const [domain, setDomain] = useState("");
  const act = useAct(() => {
    onOpenChange(false);
    setQuestion("");
    setDomain("");
  });
  const qid = useId();
  const did = useId();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[440px] max-w-full gap-0 overflow-y-auto p-0">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle>Ask an expert</SheetTitle>
          <SheetDescription className="text-[13px]">
            One model call writes the question for the owner of the domain you pick. Nothing sends: you approve the dispatch in SME questions and send it yourself.
          </SheetDescription>
        </SheetHeader>
        <form
          className="flex flex-col gap-4 px-5 py-4"
          onSubmit={(e) => {
            e.preventDefault();
            act.run(action, { ...fields, open_question: question, domain });
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !act.pending && question.trim() && domain) {
              e.preventDefault();
              e.currentTarget.requestSubmit();
            }
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={qid} className="text-[13px] font-medium">
              What do you need to know?
            </label>
            <Textarea id={qid} required value={question} onChange={(e) => setQuestion(e.target.value)} className="min-h-24" />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={did} className="text-[13px] font-medium">
              Subject area
            </label>
            <select
              id={did}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-focus"
            >
              <option value="" disabled>
                Choose a subject area
              </option>
              {domains.map((d) => (
                <option key={d} value={d}>
                  {label(d)}
                </option>
              ))}
            </select>
          </div>
          {act.error && (
            <p role="alert" className="text-[13px] text-gov-contradicts">
              {act.error}
            </p>
          )}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={act.pending || !question.trim() || !domain} aria-busy={act.pending}>
              {act.pending && <LoaderCircle aria-hidden className="animate-spin" />}
              {act.pending ? "Drafting the question" : "Draft the question"}
            </Button>
            {(!question.trim() || !domain) && <span className="text-xs text-tertiary">Write the question and pick a domain.</span>}
          </div>
        </form>
        {reviewLink && (
          <section className="border-t border-border px-5 py-4">
            <h3 className="text-[13px] font-semibold">Or send a review link</h3>
            <p className="mt-0.5 mb-3 text-[13px] text-muted-foreground">
              The expert opens this answer on any device without a login, and records their review under their own name.
            </p>
            {reviewLink}
          </section>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Not drafted yet: one draft, with its cost, and D as the key. */
export function DraftThisAnswer({
  rfpId,
  requirementId,
  costLine,
  run,
  domains,
  askExpert,
  write,
  characterLimit,
}: {
  rfpId: string;
  requirementId: string;
  costLine: string | null;
  run: (rfp_id: string, requirement_id?: string) => Promise<{ ok: boolean; message: string }>;
  domains: string[];
  askExpert: Act;
  /** Saves the person's own words as version 1. */
  write: Act;
  characterLimit: number | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const twice = usePressTwice();
  const draft = useCallback(() => {
    start(async () => {
      const r = await run(rfpId, requirementId);
      setResult(r);
      if (r.ok) toast(r.message);
      router.refresh();
    });
  }, [run, rfpId, requirementId, router]);

  usePaletteActs(
    pending || writing
      ? []
      : [
          { id: "draft", label: "Draft this answer", shortcut: "D", run: draft },
          { id: "write", label: "Write it yourself", shortcut: "W", run: () => setWriting(true) },
          { id: "ask", label: "Ask an expert", run: () => setAskOpen(true) },
        ],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || pending || writing || overlayOpen()) return;
      const key = e.key.toLowerCase();
      if (key === "d") {
        e.preventDefault();
        twice("d", `Press D again to draft this answer.${costLine ? ` ${costLine}` : ""}`, draft);
      } else if (key === "w") {
        e.preventDefault();
        setWriting(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, pending, writing, twice, costLine]);

  if (writing) return <WriteYourself requirementId={requirementId} characterLimit={characterLimit} write={write} onCancel={() => setWriting(false)} />;

  return (
    <div className="rounded-md border border-dashed border-border-strong px-6 py-8 text-center">
      <p className="text-[15px] font-semibold">No draft for this question yet</p>
      <p className="mx-auto mt-1 max-w-md text-[13px] text-pretty text-muted-foreground">
        Drafting retrieves the library answers that match, freezes that set, and writes only from it. When nothing in the library fits, write it yourself or ask an expert.
      </p>
      {pending ? (
        <p role="status" className="mt-4 inline-flex items-center gap-2 text-[13px] text-activity">
          <LoaderCircle aria-hidden className="size-4 animate-spin" />
          Drafting: retrieving sources, then writing
        </p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button onClick={draft}>
            Draft this answer
            <KbdHint onDark>D</KbdHint>
          </Button>
          <Button variant="outline" onClick={() => setWriting(true)}>
            <Pencil aria-hidden />
            Write it yourself
            <KbdHint>W</KbdHint>
          </Button>
          <Button variant="outline" onClick={() => setAskOpen(true)}>
            Ask an expert
          </Button>
        </div>
      )}
      {costLine && !pending && <p className="mt-2 text-xs text-tertiary">{costLine}</p>}
      {result && !result.ok && (
        <p role="alert" className="mx-auto mt-3 max-w-md text-[13px] text-gov-contradicts">
          {result.message}
        </p>
      )}
      <AskExpertSheet open={askOpen} onOpenChange={setAskOpen} domains={domains} fields={{ requirement_id: requirementId }} action={askExpert} />
    </div>
  );
}

/** The editor for a first version nobody drafted: same textarea as Edit answer, saved as version 1. */
function WriteYourself({ requirementId, characterLimit, write, onCancel }: { requirementId: string; characterLimit: number | null; write: Act; onCancel: () => void }) {
  const [text, setText] = useState("");
  const act = useAct();
  const id = useId();
  const save = useCallback(() => {
    if (!text.trim() || act.pending) return;
    act.run(write, { requirement_id: requirementId, response_text: text });
  }, [text, act, write, requirementId]);
  const cancel = useCallback(() => {
    if (text.trim() && !window.confirm("Discard what you wrote?")) return;
    onCancel();
  }, [text, onCancel]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || overlayOpen()) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        save();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, cancel]);
  useUnsavedGuard(!!text.trim(), "Discard what you wrote?", leavesAnswer);

  const count = plainText(text).length;
  const over = characterLimit !== null && count > characterLimit;
  return (
    <section aria-label="Your answer" className="rounded-md border border-border bg-surface px-6 pt-4 pb-5 shadow-raised">
      <label id={id} className="mb-2 block text-[13px] text-muted-foreground">
        Your answer, saved as version 1 under your name
      </label>
      <RichTextEditor ariaLabelledBy={id} autoFocus value={text} onChange={setText} />
      <p className={cn("mt-1.5 text-xs tabular-nums", over ? "text-gov-contradicts" : "text-tertiary")}>
        {count.toLocaleString()} characters
        {characterLimit ? ` of ${characterLimit.toLocaleString()}` : ""}. Checks run on it like any draft; it cites no library source unless you add one later.
      </p>
      {act.error && (
        <p role="alert" className="mt-2 text-[13px] text-gov-contradicts">
          {act.error}
        </p>
      )}
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button onClick={save} disabled={act.pending || !text.trim()} aria-busy={act.pending}>
          {act.pending && <LoaderCircle aria-hidden className="animate-spin" />}
          Save as version 1
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
      </div>
    </section>
  );
}

/** "Draft all remaining" for the list header: the whole queue as one background run (W-04), with Stop. */
export function DraftRemaining({
  rfpId,
  remaining,
  hint,
  running,
  run,
  stop,
}: {
  rfpId: string;
  remaining: number;
  hint: string;
  running: boolean;
  run: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  stop: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const call = (fn: (rfp_id: string) => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn(rfpId);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      router.refresh();
    });
  return (
    <div className="flex items-center gap-2">
      {running ? (
        <Button size="sm" variant="outline" disabled={pending} aria-busy={pending} onClick={() => call(stop)}>
          <LoaderCircle aria-hidden className="animate-spin" />
          Stop drafting
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={remaining === 0 || pending} aria-busy={pending} onClick={() => call(run)}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          {remaining > 0 ? `Draft all ${remaining}` : "Draft all remaining"}
        </Button>
      )}
      <span className="min-w-0 truncate text-xs text-tertiary" title={hint}>
        {hint}
      </span>
    </div>
  );
}
