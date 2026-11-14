"use client";

import { Tip } from "@/components/tsi/tip";
import { Optional } from "@/components/tsi/form-field";
import { Copy, Ellipsis, FileDown, Pencil, Send, UserCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { KbdHint, PlatformKeys } from "@/components/tsi/kbd-hint";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { RichBlocks } from "@/components/tsi/rich-text";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ReviewLinkForm } from "@/components/write/review-link-form";
import { plainText, FIX_MARKED_HEADING } from "@/lib/text/rich";
import { useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { useKeys } from "@/components/shell/keymap";
import { CopyAnswerButton, copyAnswerNow } from "../copy-answer";
import { usePhone } from "@/components/tsi/use-phone";
import { useDiscardConfirm } from "@/components/tsi/discard-confirm";
import { FormError } from "@/components/tsi/form-error";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";


/** The review queue moves between entries by `?id=` on one path, so a new id counts as leaving too. */
const otherEntry = (to: URL) => to.pathname !== window.location.pathname || to.searchParams.get("id") !== new URLSearchParams(window.location.search).get("id");
export interface VersionLine {
  version: number;
  who: string;
  at: string;
  /** How the words arrived: "Imported", "Edited", "Review link", "Uploaded document". */
  how: string;
  note: string | null;
  title: string;
  body: string;
}

type Result = { ok: boolean; message: string };

/** Which save a press makes: the next version back to review, or the next version approved under the saver's name. */
export type SaveMode = "review" | "approve";

/**
 * The Content tab's words, and the editor behind E. Saving writes the next version and
 * keeps the old one in History; an approved entry goes back to review, because the
 * approval covered the old words. Documents from the shelves aren't edited here: the file is the source.
 */
export function ContentEditor({
  title,
  body,
  version,
  approved,
  editable,
  history,
  save,
  saveAndApprove,
  copy,
  wordHref,
  review,
  actions,
  card,
  children,
}: {
  title: string;
  body: string;
  version: number;
  approved: boolean;
  editable: boolean;
  history: VersionLine[];
  save: (input: { title: string; body: string; note?: string; base_version: number }) => Promise<Result>;
  /** On an approved entry, the new words approved in the same act by the person saving. */
  saveAndApprove?: (input: { title: string; body: string; note?: string; base_version: number }) => Promise<Result>;
  /** What the Copy answer toast says the entry may be used for. */
  copy?: { trustStatus: string; conditions: string | null };
  wordHref?: string;
  /** Send this version to an expert by review link, from More; the sheet is held here so it outlives the menu.
   * `owner`: the entry's owner when it isn't the person looking, for "Have <owner> confirm" (B6). */
  review?: { people: ReviewPeople; create: CreateReviewLink; owner?: { id: string; name: string } | null };
  /** The entry's own acts (Record decision) end the same row. */
  actions?: React.ReactNode;
  /** The Answer card this editor is: its band carries the acts. */
  card: { id: string; title: string; bodyClassName?: string };
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [reviewing, setReviewing] = useState(false);
  // Which way the sheet was opened: the plain send for review, or with the owner already chosen.
  const [askOwner, setAskOwner] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [draftBody, setDraftBody] = useState(body);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  // Save stays live; pressed with nothing changed, it says so until there's something to save.
  const [early, setEarly] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [pending, start] = useTransition();
  // Which of the two saves is running, so its button alone shows the Spinner.
  const [approving, setApproving] = useState(false);
  const ids = { title: useId(), body: useId(), note: useId() };
  const dirty = draftTitle !== title || draftBody !== body;

  const open = useCallback(() => {
    setDraftTitle(title);
    setDraftBody(body);
    setHeadingProblem(null);
    setNote("");
    setError(null);
    setEarly(false);
    setEditing(true);
  }, [title, body]);

  // An older version comes back as the next version, through the same save (and review) as any edit.
  const restore = useCallback((l: VersionLine) => {
    setDraftTitle(l.title || title);
    setDraftBody(l.body);
    setHeadingProblem(null);
    setNote(`Restored version ${l.version}`);
    setError(null);
    setShowHistory(false);
    setEditing(true);
  }, [title]);

  const { ask, dialog } = useDiscardConfirm();
  const cancel = useCallback(async () => {
    if (dirty && !(await ask("Discard your changes to this entry?"))) return;
    setEditing(false);
    setError(null);
  }, [dirty, ask]);

  // Only the Save and approve button passes "approve": ⌘↵ and the form's own submit save for review (rule 12).
  const saveAs = useCallback((mode: SaveMode) => {
    const approve = mode === "approve";
    if (pending) return;
    // D-425: a heading that would come back as words is refused before anything else; the edits stay.
    if (headingProblem) return setError(FIX_MARKED_HEADING);
    if (!dirty) return setEarly(true);
    setApproving(approve);
    start(async () => {
      const r = await (approve && saveAndApprove ? saveAndApprove : save)({ title: draftTitle, body: draftBody, note: note.trim() || undefined, base_version: version });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      setEditing(false);
      router.refresh();
    });
  }, [headingProblem, dirty, pending, save, saveAndApprove, draftTitle, draftBody, note, version, router]);

  const formRef = useRef<HTMLFormElement>(null);
  useKeys([{ keys: "e", moves: true, label: "Edit the entry", enabled: editable && !editing, run: open }], { group: "Library entry" });
  useKeys([{ keys: "mod+enter", label: "Save the new version", enabled: editing, run: () => saveAs("review") }], { within: formRef, group: "Library entry" });
  // Esc leaves editing from anywhere on the page while the editor is open.
  useKeys([{ keys: "escape", moves: true, label: "Stop editing", enabled: editing, run: () => void cancel() }], { layer: "page", within: formRef, group: "Library entry" });
  useUnsavedGuard(editing && dirty, "Discard your changes to this entry?", otherEntry);

  const latest = history.at(-1);
  const byline = latest && history.length > 1 ? `${latest.how} by ${latest.who}, ${latest.at}` : null;

  // The acts end the Answer card's band (rule 10: Edit ghost, Copy answer secondary, the decision primary, the rest in More).
  // On a phone a writer's band holds the title and the decision only: Edit and Copy answer move into More, so the band stays
  // one row. The band hides them by CSS (no shift on the first paint); More lists them once the page knows it is a phone.
  const foldable = !!actions && editable;
  const fold = usePhone() && foldable;
  const more = (review || (editable && wordHref) || fold) && (
    <DropdownMenu>
      <Tip text="More">
        <DropdownMenuTrigger aria-label="More for this entry" render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground data-popup-open:bg-surface-hover" />}>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {fold && editable && (
          <DropdownMenuItem onClick={open}>
            <Pencil aria-hidden />
            Edit
          </DropdownMenuItem>
        )}
        {fold && copy && (
          <DropdownMenuItem onClick={() => copyAnswerNow({ body, trustStatus: copy.trustStatus, conditions: copy.conditions })}>
            <Copy aria-hidden />
            Copy answer
          </DropdownMenuItem>
        )}
        {review?.owner && (
          <DropdownMenuItem onClick={() => (setAskOwner(true), setReviewing(true))}>
            <UserCheck aria-hidden />
            Have {review.owner.name} confirm…
          </DropdownMenuItem>
        )}
        {review && (
          <DropdownMenuItem onClick={() => (setAskOwner(false), setReviewing(true))}>
            <Send aria-hidden />
            Send for review…
          </DropdownMenuItem>
        )}
        {editable && wordHref && (
          <DropdownMenuItem render={<a href={wordHref} download />}>
            <FileDown aria-hidden />
            Download a Word copy to edit
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const bar = (editable || copy || actions || review || (editable && wordHref)) && !editing && (
    <>
      {editable && (
        <Tip text="Edit · E"><Button variant="ghost" size="sm" onClick={open} className={cn(foldable && "max-sm:hidden")}>
          <Pencil aria-hidden />
          Edit
        </Button></Tip>
      )}
      {copy && <CopyAnswerButton body={body} trustStatus={copy.trustStatus} conditions={copy.conditions} className={cn(foldable && "max-sm:hidden")} />}
      {actions && <span className="flex items-center gap-2">{actions}</span>}
      {/* Rule 10: Send for review and the Word copy wait in More, not beside the entry's decision. */}
      {more}
    </>
  );

  return (
    <Card id={card.id} title={card.title} actions={bar || undefined} bodyClassName={card.bodyClassName}>
    <div className="flex flex-col gap-3">
      {dialog}
      {review && (
        <ReviewSheet
          // A fresh form for each way in, so the owner's preset never lingers in the plain one.
          key={askOwner ? "owner" : "any"}
          open={reviewing}
          onOpenChange={setReviewing}
          version={version}
          people={review.people}
          create={review.create}
          owner={askOwner ? review.owner : null}
        />
      )}
      {/* "Version 1" on every imported entry says nothing; the line shows once there is history. */}
      {history.length > 1 && !editing && (
        <p className="flex flex-wrap items-baseline gap-x-3 text-table text-muted-foreground">
          <span className="tabular-nums">
            Version {version}
            {byline ? ` · ${byline}` : ""}
          </span>
          <button type="button" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)} className={LINK_INLINE}>
            {showHistory ? "Hide history" : `History (${history.length})`}
          </button>
        </p>
      )}

      {showHistory && !editing && <History lines={history} current={version} onRestore={editable ? restore : undefined} />}

      {editing ? (
        <form
          ref={formRef}
          className="flex flex-col gap-3"
          // The rich-text editor claims Esc (it selects the parent node) before the keymap sees it, so Esc typed in it cancels here.
          onKeyDown={(e) => {
            if (e.key === "Escape" && e.nativeEvent.defaultPrevented && (e.target as HTMLElement).isContentEditable) void cancel();
          }}
          onSubmit={(e) => {
            e.preventDefault();
            saveAs("review");
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.title} className="text-table">
              Question or heading
            </label>
            <Input id={ids.title} value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label id={`${ids.body}-label`} htmlFor={ids.body} className="text-table">
              Answer
            </label>
            <RichTextEditor id={ids.body} ariaLabelledBy={`${ids.body}-label`} autoFocus value={draftBody} onChange={(md, problem) => { setDraftBody(md); setHeadingProblem(problem); }} />
            <p className="text-meta text-tertiary tabular-nums">{plainText(draftBody).length.toLocaleString()} characters</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.note} className="text-table">
              What changed <Optional />
            </label>
            <Input id={ids.note} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Updated the SOC 2 report date." />
          </div>
          {(error || (early && !dirty)) && (
            <FormError>
              {error ?? "Change the question or the answer first."}
            </FormError>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <p className="min-w-0 flex-1 text-table text-muted-foreground">
              Saving writes version {version + 1}
              {approved ? (saveAndApprove ? ". Save for review sends it back to review; Save and approve approves the new words under your name" : " and sends it back to review") : ""}. The old version stays in History.
            </p>
            <Button type="button" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
            {approved && saveAndApprove ? (
              <>
                {/* Rule 11: Save and approve is the primary here, so ⌘↵ (which saves for review) is named in the tooltip, not on a chip. */}
                <Tip text={<PlatformKeys>Save for review · ⌘↵</PlatformKeys>}>
                  <Button type="submit" variant="outline" disabled={pending && approving} pending={pending && !approving}>
                    Save for review
                  </Button>
                </Tip>
                <Button type="button" disabled={pending && !approving} pending={pending && approving} onClick={() => saveAs("approve")}>
                  Save and approve
                </Button>
              </>
            ) : (
              <Button type="submit" pending={pending}>
                Save as version {version + 1}
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
            )}
          </div>
        </form>
      ) : (
        children
      )}
    </div>
    </Card>
  );
}

function History({ lines, current, onRestore }: { lines: VersionLine[]; current: number; onRestore?: (l: VersionLine) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ol className="divide-y divide-divider border-y border-divider text-table">
      {[...lines].reverse().map((l) => (
        <li key={l.version}>
          <button
            type="button"
            aria-expanded={open === l.version}
            onClick={() => setOpen(open === l.version ? null : l.version)}
            className="flex w-full items-baseline gap-3 px-1 py-2 text-left hover:bg-surface-hover outline-none focus-visible:focus-ring focus-visible:-outline-offset-2"
          >
            <span className="w-8 shrink-0 font-mono text-meta text-muted-foreground">v{l.version}</span>
            <span className="min-w-0 flex-1 truncate">
              {l.how} by {l.who}
              {l.note ? <span className="text-muted-foreground"> · {l.note}</span> : null}
            </span>
            <span className="shrink-0 text-meta text-tertiary">{l.version === current ? "Current" : l.at}</span>
          </button>
          {open === l.version && (
            <div className="border-t border-divider bg-surface-subtle px-3 py-3">
              {l.title && <p className="mb-2 font-semibold">{l.title}</p>}
              <div className="text-muted-foreground">
                <RichBlocks text={l.body} blockClassName="mb-3 last:mb-0" />
              </div>
              {onRestore && l.version !== current && (
                <Button variant="outline" size="sm" className="mt-3" onClick={() => onRestore(l)}>
                  Restore this version
                </Button>
              )}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

type ReviewPeople = Array<{ id: string; name: string; department: string | null }>;
type CreateReviewLink = (input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => Promise<Result & { path?: string; expires_at?: string }>;

/** What the owner is asked, filled in for them to change. */
const OWNER_ASK = "Confirm this entry is still right, or edit it.";

/** The review-link sheet, opened from the entry's More menu. With `owner`, the owner is chosen and asked to confirm. */
function ReviewSheet({ open, onOpenChange, version, people, create, owner }: { open: boolean; onOpenChange: (open: boolean) => void; version: number; people: ReviewPeople; create: CreateReviewLink; owner?: { id: string; name: string } | null }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="gap-0 overflow-y-auto p-0">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle>{owner ? `Have ${owner.name} confirm` : "Send for review"}</SheetTitle>
          <SheetDescription className="text-table">
            {owner
              ? `${owner.name} opens version ${version} of this entry on any device without a login. Their edit becomes a new version; trust changes when they, as its owner, record a decision.`
              : `The expert opens version ${version} of this entry on any device without a login. Their edit becomes a new version; trust changes only when its owner records a decision.`}
          </SheetDescription>
        </SheetHeader>
        <div className="px-5 py-4">
          <ReviewLinkForm people={people} version={version} create={create} noun="entry" preset={owner ? { reviewer: owner.id, ask: OWNER_ASK } : undefined} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
