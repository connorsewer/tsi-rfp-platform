"use client";

import { Optional } from "@/components/tsi/form-field";
import { RADIO_RING } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import { useKeys } from "@/components/shell/keymap";
import { markersForEditing } from "@/components/write/citations";
import { label } from "@/components/rfp/labels";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { Textarea } from "@/components/ui/textarea";
import { FIX_MARKED_HEADING } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { DRAFTER_WORDS_LINE } from "@/lib/draft/authorship-words";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";

const ACTIONS = [
  ["approve_accurate", "Approve as written"],
  ["approve_with_conditions", "Approve with conditions"],
  ["edit_and_approve", "Edit and approve"],
  ["return_for_clarification", "Send back with a question"],
  ["mark_unsupported", "We cannot support or deliver this"],
  ["ask_other_domain", "Another subject area should review it"],
] as const;
type Action = (typeof ACTIONS)[number][0];

/**
 * sme-packet.md "Your decision". No action is preselected; a reason is required for every
 * action except a plain approve; the named reviewer is the actor whoever holds the link.
 */
export function ReviewLinkForm({
  reviewerName,
  answerText,
  sources,
  domains,
  unsupportedFirst,
  flagged = false,
  blocked = false,
  clearedBy,
  isLibraryItem,
  drafterWords = false,
  heading = true,
  startWrong = false,
  record,
}: {
  reviewerName: string;
  answerText: string;
  /** The page's numbered source list, so the editor's [1] matches the pills above it. */
  sources?: ReadonlyArray<{ content_item_id: string; rank: number }>;
  domains: string[];
  unsupportedFirst: boolean;
  /** A blocked or contradicted claim stands on the answer: lead with "Something's wrong", not Approve. */
  flagged?: boolean;
  /** D-253: a claim our checks blocked stands, so "Approve as written" isn't offered; one line says who clears it. */
  blocked?: boolean;
  /** Who clears a blocked claim: the person who sent the link. */
  clearedBy?: string;
  isLibraryItem: boolean;
  /** The version being reviewed is the drafter's words, unchanged. Said the same to everyone who opens the link. */
  drafterWords?: boolean;
  /** False where the sheet around the form already asks "Is this answer correct?". */
  heading?: boolean;
  /** Code on #778: the sheet a blocked answer's "Say what to change" opens starts at the choices, not at a button saying the same. */
  startWrong?: boolean;
  record: (input: { action: string; reason?: string; conditions?: string; edited_text?: string; requested_domain?: string }) => Promise<{ ok: boolean; message: string }>;
}) {
  const [action, setAction] = useState<Action | "">("");
  // "looks right" is one large button; the other outcomes wait under "Something's wrong".
  const [wrong, setWrong] = useState(startWrong);
  const [reason, setReason] = useState("");
  const [conditions, setConditions] = useState("");
  // The editor shows markers as [1], never ids, and restores them on save.
  const editable = useMemo(() => markersForEditing(answerText, sources), [answerText, sources]);
  const [edited, setEdited] = useState(editable.text);
  const [domain, setDomain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const ids = { reason: useId(), cond: useId(), edit: useId(), domain: useId() };

  const others = ACTIONS.filter((a) => a[0] !== "approve_accurate");
  // D-253: with a blocked claim, nothing here approves; what to change rides on the send-back.
  const offered = blocked
    ? others.filter((a) => a[0] !== "approve_with_conditions" && a[0] !== "edit_and_approve").map(([v, t]) => [v, v === "return_for_clarification" ? "Say what to change" : t] as const)
    : others;
  const order = unsupportedFirst ? [ACTIONS[4], ...offered.filter((a) => a[0] !== "mark_unsupported")] : offered;
  const reasonRequired = action !== "" && action !== "approve_accurate";
  const missing =
    action === ""
      ? "Choose what you want to record."
      : reasonRequired && !reason.trim()
        ? action === "edit_and_approve"
          ? "Say what you changed and why."
          : "Say why. Your reason stays on the record."
        : action === "approve_with_conditions" && !conditions.trim()
          ? "Write the conditions."
          : action === "ask_other_domain" && !domain
            ? "Choose the other domain."
            : action === "edit_and_approve" && edited.trim() === editable.text.trim()
              ? "Change the text, or pick a different action."
              : null;

  const submit = (chosen: Action | "" = action) => {
    if (pending || chosen === "") return;
    if (chosen === action && missing) return;
    // D-425: the edited words keep every heading, or nothing is recorded.
    if (chosen === "edit_and_approve" && headingProblem) return setError(FIX_MARKED_HEADING);
    setError(null);
    start(async () => {
      const r =
        chosen === "approve_accurate"
          ? await record({ action: chosen, reason: wrong ? "" : reason })
          : await record({ action: chosen, reason, conditions, edited_text: chosen === "edit_and_approve" ? editable.restore(edited) : undefined, requested_domain: domain || undefined });
      if (!r.ok) setError(r.message);
      else {
        // The thank-you and the next entry land at the top of the page.
        router.refresh();
        window.scrollTo({ top: 0 });
      }
    });
  };

  const pick = (a: Action) => {
    setWrong(true);
    setAction(a);
  };

  // 1 to 5 pick one of the other outcomes, E jumps to the editor, ⌘↵ records (desktop).
  const formRef = useRef<HTMLFormElement>(null);
  useKeys(
    [
      { keys: "mod+enter", label: "Record your review", run: () => formRef.current?.requestSubmit() },
      ...order.slice(0, 5).map(([value], i) => ({ keys: String(i + 1), label: i === 0 ? `Choose what is wrong (1 to ${Math.min(order.length, 5)})` : undefined, run: () => pick(value) })),
      // D-253: no editor past a blocked claim, so no E.
      ...(blocked
        ? []
        : [
            {
              keys: "e",
              label: "Edit the answer",
              run: () => {
                pick("edit_and_approve");
                setTimeout(() => document.getElementById(ids.edit)?.focus(), 0);
              },
            },
          ]),
    ],
    { layer: "page", within: formRef, group: "Review link" },
  );

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {!wrong && blocked ? (
        // D-253: no approving past a blocked claim from the packet; the requester clears it in Signet.
        <div className="flex flex-col gap-3">
          {heading && <h2 className="text-title-sm font-semibold">Is this answer correct?</h2>}
          {drafterWords && <p className="text-table text-muted-foreground">{DRAFTER_WORDS_LINE}</p>}
          <p className="text-body text-pretty text-muted-foreground">
            Our checks found a statement in this answer that TSI&rsquo;s records do not support, so you cannot approve it here. {clearedBy ? `${clearedBy} fixes it in Signet` : "The person who sent you this link fixes it in Signet"}. Tell us what to change.
          </p>
          <Button type="button" className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6" onClick={() => setWrong(true)}>
            Tell us what to change
          </Button>
        </div>
      ) : !wrong && flagged ? (
        // With a flagged claim above, Something's wrong leads and Approve says the claim is right.
        <div className="flex flex-col gap-3">
          {heading && <h2 className="text-title-sm font-semibold">Is this answer correct?</h2>}
          {drafterWords && <p className="text-table text-muted-foreground">{DRAFTER_WORDS_LINE}</p>}
          <p className="text-body text-muted-foreground">Our checks found a statement that may not be correct. Tell us what to change, or approve the answer if the statement is correct.</p>
          {/* Change 15: two equal acts, full width at 44 px and one type size; approving over a flag still says why. */}
          <Button type="button" className="h-11 w-full text-body" onClick={() => setWrong(true)}>
            Something&rsquo;s wrong
          </Button>
          <Button type="button" variant="outline" className="h-11 w-full flex-col gap-0 text-body leading-5" pending={pending} onClick={() => submit("approve_accurate")}>
            Approve as written
            <span className="text-meta leading-4 font-normal text-muted-foreground">The statement is correct</span>
          </Button>
        </div>
      ) : !wrong ? (
        <div className="flex flex-col gap-3">
          {heading && <h2 className="text-title-sm font-semibold">Is this answer correct?</h2>}
          {drafterWords && <p className="text-table text-muted-foreground">{DRAFTER_WORDS_LINE}</p>}
          <Button type="button" className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6" pending={pending} onClick={() => submit("approve_accurate")}>
            Approve as written
          </Button>
          <button type="button" onClick={() => setWrong(true)} className={cn(LINK_ALONE, "inline-flex min-h-11 items-center self-start text-body")}>
            Something&rsquo;s wrong
          </button>
        </div>
      ) : (
        // Rule 5: 1 to 5 still pick an outcome; the ? sheet names them, so the rows carry no key chips.
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 text-title-sm font-semibold">What is wrong?</legend>
          {order.map(([value, text]) => (
            <label
              key={value}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-3 rounded-sm border px-3 text-body transition-colors duration-(--dur-1) ease-out-ui has-focus-visible:focus-ring",
                action === value ? "border-activity bg-selection" : "border-border hover:bg-surface-hover",
              )}
            >
              <input type="radio" name="action" value={value} checked={action === value} onChange={() => setAction(value)} className={`size-4 ${RADIO_RING}`} />
              <span className="flex-1">{text}</span>
            </label>
          ))}
          {/* Opened straight at the choices, there is nothing to go back to: closing the sheet is back. */}
          {!startWrong && (
            <button
              type="button"
              onClick={() => {
                setWrong(false);
                setAction("");
              }}
              className={cn(LINK_ALONE, "mt-1 inline-flex min-h-11 items-center self-start text-body")}
            >
              {blocked ? "Back" : "Back: nothing is wrong"}
            </button>
          )}
        </fieldset>
      )}

      {action === "edit_and_approve" && (
        <div className="flex flex-col gap-1.5">
          <label id={`${ids.edit}-label`} htmlFor={ids.edit} className="text-table">
            {isLibraryItem ? "Your wording (saved as a new version of the entry; its owner approves it for use)" : "Your wording (saved as a new version of the answer)"}
          </label>
          <RichTextEditor id={ids.edit} ariaLabelledBy={`${ids.edit}-label`} value={edited} onChange={(md, problem) => { setEdited(md); setHeadingProblem(problem); }} contentClassName="min-h-48" />
        </div>
      )}
      {action === "approve_with_conditions" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.cond} className="text-table">
            Conditions
          </label>
          <Textarea id={ids.cond} value={conditions} onChange={(e) => setConditions(e.target.value)} className="min-h-20 text-base pointer-fine:text-body" placeholder="Canada only. Not for healthcare RFPs." />
        </div>
      )}
      {action === "ask_other_domain" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.domain} className="text-table">
            Which subject area should also review it
          </label>
          <select
            id={ids.domain}
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            className="h-11 rounded-sm border border-border-strong bg-surface px-2 text-base outline-none focus-visible:focus-ring pointer-fine:h-control pointer-fine:text-body"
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
      )}
      {wrong && action !== "" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.reason} className="text-table">
            {action === "edit_and_approve" ? "What you changed and why" : reasonRequired ? "Reason" : <>Reason <Optional /></>}
          </label>
          <Textarea id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-20 text-base pointer-fine:text-body" />
        </div>
      )}

      <p className="text-table text-muted-foreground">
        Records as <b className="font-semibold text-foreground">{reviewerName}</b>. Not you? Tell the person who sent the link.
      </p>
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      {wrong && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-11 px-4 text-body pointer-fine:h-control">
            Record your review
            <KbdHint onDark className="hidden sm:inline-flex">
              ⌘↵
            </KbdHint>
          </SubmitButton>
        </div>
      )}
    </form>
  );
}
