"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { FIELD_LABEL, HELP, useMoveOn } from "@/components/tsi/human-act";
import { useHeldKeys, useRestore, useUndo } from "@/components/shell/undo";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { readableCitations } from "@/components/write/citations";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import type { AnswerInReview } from "@/lib/today/detail";
import { CHECKS_NOT_READ } from "@/lib/review/approved";
import { ActBar, DetailScroll } from "./act-parts";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { plainDetail } from "@/components/tsi/governance-map";

/**
 * review_answers inline. One answer at a time, riskiest first: blocked and
 * contradicted claims, then the ones that commit TSI (D-044), then new text. A clean answer approves here through Write's own
 * `approveAnswer`; one the checks have not read approves too and the approval records that (D-560); a flagged one opens in Write, where
 * the evidence sits beside the claim and an override has room for its reason. Either can
 * go back to drafting here with a reason, through `sendAnswerBack`.
 */
export function AnswersInlineForm({
  rfpId,
  answers: all,
  actorName,
  writeHref,
  head,
  approve,
  sendBack,
  runChecks,
}: {
  rfpId: string;
  answers: AnswerInReview[];
  actorName: string;
  /** Write › Answers, opened on one question. */
  writeHref: string;
  nextHref: string;
  head: React.ReactNode;
  approve: (rfp_id: string, formData: FormData) => Promise<ReviewActionResult>;
  sendBack: (rfp_id: string, formData: FormData) => Promise<ReviewActionResult>;
  runChecks: (rfp_id: string, response_item_id: string) => Promise<ReviewActionResult>;
}) {
  const ids = useId();
  const router = useRouter();
  const [currentId, setCurrentId] = useState(all[0]?.id ?? "");
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { hold } = useUndo();
  // D-100: an answer approved or sent back leaves at once and waits for Undo.
  const heldKeys = useHeldKeys();
  const answers = all.filter((a) => !heldKeys.includes(`answer:${a.id}`));
  const restore = (d: { id: string; reason: string }) => {
    setCurrentId(d.id);
    setReturning(!!d.reason);
    setReason(d.reason);
    setError(null);
  };
  const moveOn = useMoveOn(restore);
  useRestore("answer:*", restore);

  const index = Math.max(0, answers.findIndex((a) => a.id === currentId));
  const item = answers[index] ?? null;
  const clean = answers.filter((a) => a.flags.length === 0 && a.checked).length;

  function pick(id: string) {
    setCurrentId(id);
    setReturning(false);
    setReason("");
    setError(null);
  }

  function check() {
    if (!item || pending) return;
    const id = item.id;
    setError(null);
    start(async () => {
      const r = await runChecks(rfpId, id);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(`Checking ${item.label}`, { description: r.message });
      router.refresh();
    });
  }

  function act(kind: "approve" | "send_back") {
    if (!item || pending) return;
    const fd = new FormData();
    fd.set("response_item_id", item.id);
    if (kind === "send_back") fd.set("reason", reason.trim());
    setError(null);
    const commit = () => (kind === "approve" ? approve(rfpId, fd) : sendBack(rfpId, fd));
    // D-560: the toast says what the approval records when the checks had not read these words.
    const what = kind === "approve" ? `Approved ${item.label}${item.checked ? "" : `. ${CHECKS_NOT_READ}`}` : `Sent ${item.label} back`;
    const data = { id: item.id, reason: kind === "send_back" ? reason : "" };
    const rest = answers.filter((a) => a.id !== item.id);
    if (rest.length === 0) {
      moveOn.record(commit, { what, data });
      return;
    }
    hold({ key: `answer:${item.id}`, message: what, back: `${window.location.pathname}${window.location.search}`, data, commit });
    pick(rest[Math.min(index, rest.length - 1)].id);
  }

  if (!item) return null;
  const flagged = item.flags.length > 0;
  const unchecked = !flagged && !item.checked;
  const openHref = `${writeHref}?requirement=${item.requirementId}`;

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        // D-560: an answer the checks have not read is approved too; the approval records that.
        if (returning) act("send_back");
        else if (!flagged) act("approve");
      }}
    >
      <DetailScroll>
        {head}
        <section aria-labelledby={`${ids}-q`} className="mt-5 flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <h3 id={`${ids}-q`} className="text-table font-semibold">
              {item.label} <span className="font-normal text-muted-foreground">· version {item.version} · {label(item.status).toLowerCase()}{item.binding ? " · commits TSI" : item.newText ? " · new text" : ""}</span>
            </h3>
            <span className="ml-auto shrink-0 text-meta text-muted-foreground tabular-nums">
              {index + 1} of {answers.length}
              {clean > 0 && answers.length > 1 ? ` · ${clean} with no flags` : ""}
            </span>
          </div>
          {item.question && <p className="text-table text-pretty">{item.question}</p>}
          <div className="max-h-80 overflow-y-auto rounded-sm border border-border bg-surface px-3 py-2 font-reading text-reading whitespace-pre-line text-pretty">{readableCitations(item.answer)}</div>
          {flagged ? (
            <div className="flex flex-col gap-2 rounded-sm bg-surface-subtle px-3 py-2 text-table">
              <p className="font-semibold">
                {item.flags.length} {item.flags.length === 1 ? "flag" : "flags"} on this answer. Approve it in Write, with the evidence beside each claim.
              </p>
              <ul className="flex flex-col gap-1.5">
                {item.flags.map((f, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-2">
                    <GovernanceChip family={f.family} label={f.label} icon={f.icon} />
                    <span className="min-w-0 flex-1 text-pretty">{f.detail ? plainDetail(f.detail) : f.claim}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : unchecked && item.checking ? (
            <p className={HELP} role="status">
              The checks are reading this version now. This updates when they finish.
            </p>
          ) : unchecked ? (
            <p className={HELP}>
              The checks have not read this version yet. They read every number, certification, promise and citation against the library.
            </p>
          ) : (
            <p className={HELP}>
              No flags: every number matches a fact, every source supports the answer and no statement is blocked.
              {item.binding ? " It commits TSI to terms the buyer can hold it to, so read them before approving." : ""}
            </p>
          )}
          {returning && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
                What is missing
              </label>
              <Textarea id={`${ids}-reason`} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-14" rows={2} placeholder="The drafter reads this" />
            </div>
          )}
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
        </section>
      </DetailScroll>
      <ActBar actor={actorName}>
        {returning ? (
          <>
            <SubmitButton missing={reason.trim() ? null : "Say what is missing."}>
              Send back
            </SubmitButton>
            <Button type="button" variant="ghost" onClick={() => setReturning(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            {flagged ? (
              <Button data-primary-act render={<Link href={openHref} />} nativeButton={false}>
                <ArrowUpRight aria-hidden />
                Review in Write
              </Button>
            ) : (
              <Button type="submit" data-primary-act>
                Approve answer
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={() => setReturning(true)}>
              Send back
            </Button>
            {unchecked && (
              // Design on #1129: never looks disabled; a press while they run says they already are.
              <Button type="button" variant="ghost" onClick={check} pending={pending}>
                {item.checking ? "Checks are running" : "Run checks"}
              </Button>
            )}
          </>
        )}
        {answers.length > 1 && (
          <Button type="button" variant="ghost" onClick={() => pick(answers[(index + 1) % answers.length].id)}>
            Skip for now
          </Button>
        )}
      </ActBar>
    </form>
  );
}
