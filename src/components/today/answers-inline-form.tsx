"use client";

import { ArrowUpRight, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { FIELD_LABEL, HELP, markRecorded } from "@/components/tsi/human-act";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { readableCitations } from "@/components/write/citations";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import type { AnswerInReview } from "@/lib/today/detail";
import { ActBar, DetailScroll } from "./act-parts";

/**
 * review_answers inline. One answer at a time, the ones with no flags first and, within each,
 * the ones that commit TSI (D-044). A clean answer approves here through Write's own
 * `approveAnswer`; one whose checks haven't run gets them run here first (audit W-01); a flagged one opens in Write, where
 * the evidence sits beside the claim and an override has room for its reason. Either can
 * go back to drafting here with a reason, through `sendAnswerBack`.
 */
export function AnswersInlineForm({
  rfpId,
  answers,
  actorName,
  writeHref,
  nextHref,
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
  const [currentId, setCurrentId] = useState(answers[0]?.id ?? "");
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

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
    start(async () => {
      const r = kind === "approve" ? await approve(rfpId, fd) : await sendBack(rfpId, fd);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(kind === "approve" ? `Approved ${item.label} as ${actorName}` : `Sent ${item.label} back to drafting`, { description: r.message });
      const rest = answers.filter((a) => a.id !== item.id);
      if (rest.length === 0) {
        markRecorded();
        router.replace(nextHref, { scroll: false });
        return;
      }
      pick(rest[Math.min(index, rest.length - 1)].id);
      router.refresh();
    });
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
        if (returning) {
          if (reason.trim()) act("send_back");
        } else if (unchecked) {
          if (!item.checking) check();
        }
        else if (!flagged) act("approve");
      }}
    >
      <DetailScroll>
        {head}
        <section aria-labelledby={`${ids}-q`} className="mt-5 flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <h3 id={`${ids}-q`} className="text-table font-semibold">
              {item.label} <span className="font-normal text-muted-foreground">· version {item.version} · {label(item.status).toLowerCase()}{item.binding ? " · commits TSI" : ""}</span>
            </h3>
            <span className="ml-auto shrink-0 text-meta text-muted-foreground tabular-nums">
              {index + 1} of {answers.length}
              {clean > 0 && answers.length > 1 ? ` · ${clean} with no flags` : ""}
            </span>
          </div>
          {item.question && <p className="text-table text-pretty text-muted-foreground">{item.question}</p>}
          <div className="max-h-80 overflow-y-auto rounded-sm border border-border bg-surface px-3 py-2 text-reading whitespace-pre-line text-pretty">{readableCitations(item.answer)}</div>
          {flagged ? (
            <div className="flex flex-col gap-2 rounded-sm bg-surface-subtle px-3 py-2 text-table">
              <p className="font-medium">
                {item.flags.length} {item.flags.length === 1 ? "flag" : "flags"} on this answer. Approve it in Write, with the evidence beside each claim.
              </p>
              <ul className="flex flex-col gap-1.5">
                {item.flags.map((f, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-2">
                    <GovernanceChip family={f.family} label={f.label} icon={f.icon} />
                    <span className="min-w-0 flex-1 text-pretty">{f.detail || f.claim}</span>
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
              Checks haven&rsquo;t run on this version yet. Run them first: they read every number, certification, promise and citation against the library.
            </p>
          ) : (
            <p className={HELP}>
              No flags: every number resolves, every citation holds and no claim is blocked.
              {item.binding ? " It commits TSI to terms the buyer can hold it to, so read them before approving." : ""}
            </p>
          )}
          {returning && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
                What&rsquo;s missing
              </label>
              <Textarea id={`${ids}-reason`} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-14" rows={2} placeholder="The drafter reads this" />
            </div>
          )}
          {error && (
            <p role="alert" className="text-table text-gov-contradicts">
              {error}
            </p>
          )}
        </section>
      </DetailScroll>
      <ActBar actor={actorName}>
        {answers.length > 1 && (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => pick(answers[(index + 1) % answers.length].id)}>
            Skip for now
          </Button>
        )}
        {returning ? (
          <>
            <Button type="button" variant="ghost" onClick={() => setReturning(false)}>
              Cancel
            </Button>
            <Button type="submit" data-primary-act disabled={!reason.trim() || pending} aria-busy={pending}>
              {pending && <LoaderCircle aria-hidden className="animate-spin" />}
              Send back to drafting
              <KbdHint onDark>⌘↵</KbdHint>
            </Button>
          </>
        ) : (
          <>
            <Button type="button" variant="ghost" onClick={() => setReturning(true)}>
              Send back
            </Button>
            {unchecked ? (
              <Button type="submit" data-primary-act disabled={pending || item.checking} aria-busy={pending || item.checking}>
                {(pending || item.checking) && <LoaderCircle aria-hidden className="animate-spin" />}
                {item.checking ? "Checking" : "Run checks"}
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
            ) : flagged ? (
              <Button data-primary-act render={<Link href={openHref} />} nativeButton={false}>
                <ArrowUpRight aria-hidden />
                Review in Write
              </Button>
            ) : (
              <Button type="submit" data-primary-act disabled={pending} aria-busy={pending}>
                {pending && <LoaderCircle aria-hidden className="animate-spin" />}
                Approve answer
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
            )}
          </>
        )}
      </ActBar>
    </form>
  );
}
