"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { draftOneAnswer } from "@/app/rfps/[rfp_id]/drafting/actions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { LINK_QUIET, TextLink } from "@/components/tsi/text-link";

/**
 * Writer view W2: an empty answer on the Document offers its start in place, with the cost on
 * the button. Drafting from the library runs here; writing it yourself or asking an expert opens
 * the question on Answers, where those sheets live. Change 11: at rest it is one quiet "Start this
 * answer" link, so 82 empty answers don't print 82 prices; the press opens the start, cost and all.
 * The link is drawn in ink so the drafted answers stay the strongest shape on a mostly empty sheet;
 * its accessible name adds the row's number, so a screen reader's list of them isn't one name repeated.
 */
export function AnswerStart({ rfpId, requirementId, label, cost, declined, held, heldWords = false, heldList = false, answersHref, lead = false }: { rfpId: string; requirementId: string; label?: string; cost: string | null; declined: string | null; held?: string | null; heldWords?: boolean; heldList?: boolean; answersHref: string; /** On Draft's focus card the draft press shows at once and is the card's one dark button. */ lead?: boolean }) {
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const router = useRouter();
  // The press swaps the link for the start, so focus moves to the start's first control, never to <body>.
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) first.current?.focus();
  }, [open]);
  const draft = () =>
    start(async () => {
      const r = await draftOneAnswer(rfpId, requirementId);
      toast(r.message);
      if (r.ok) router.refresh();
    });
  // D-196: while its list waits on a confirm, the question isn't drafted, so there is no draft button to press.
  if (held)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-table text-pretty text-tertiary">{heldWords ? (heldList ? "Drafting waits until this row\u2019s words are checked against the scan and that file\u2019s list is confirmed." : "Drafting waits until this row\u2019s words are checked against the scan.") : `Drafting waits until someone confirms the requirements list read from ${held}.`}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-meta">
          {heldWords ? <TextLink href={`/rfps/${rfpId}/requirements?req=${encodeURIComponent(requirementId)}`}>Check the words on Requirements</TextLink> : <TextLink href={`/rfps/${rfpId}/requirements`}>Confirm the list on Requirements</TextLink>}
          <TextLink href={answersHref}>Write it, or ask an expert</TextLink>
        </div>
      </div>
    );
  if (!declined && !open && !lead)
    return (
      <p className="text-table">
        <button type="button" onClick={() => setOpen(true)} aria-label={label ? `Start this answer ${label}` : undefined} className={LINK_QUIET}>
          Start this answer
        </button>
      </p>
    );
  return (
    <div className="flex flex-col gap-2">
      {declined ? <p className="text-table text-pretty text-tertiary">{declined}</p> : <p className="text-table text-tertiary italic">Not drafted yet</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-meta">
        <Button ref={first} variant={lead ? "default" : "outline"} size={lead ? "default" : "sm"} onClick={draft} disabled={pending}>
          {pending && <Spinner />}
          {pending ? "Drafting…" : declined ? "Try drafting again" : "Draft from the library"}
          {!pending && cost && <span className={lead ? undefined : "text-tertiary"}>{cost}</span>}
        </Button>
        <TextLink href={answersHref}>
          Write it, or ask an expert
        </TextLink>
      </div>
    </div>
  );
}

