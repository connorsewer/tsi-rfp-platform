"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { draftOneAnswer } from "@/app/rfps/[rfp_id]/drafting/actions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TextLink } from "@/components/tsi/text-link";

/**
 * Writer view W2: an empty answer on the Document offers its start in place, with the cost on
 * the button. Drafting from the library runs here; writing it yourself or asking an expert opens
 * the question on Answers, where those sheets live.
 */
export function AnswerStart({ rfpId, requirementId, cost, declined, held, answersHref }: { rfpId: string; requirementId: string; cost: string | null; declined: string | null; held?: string | null; answersHref: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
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
        <p className="text-table text-pretty text-tertiary">Drafting waits until someone confirms the requirements list read from {held}.</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-meta">
          <TextLink href={`/rfps/${rfpId}/requirements`}>Confirm the list on Requirements</TextLink>
          <TextLink href={answersHref}>Write it, or ask an expert</TextLink>
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      {declined ? <p className="text-table text-pretty text-tertiary">{declined}</p> : <p className="text-table text-tertiary italic">Not drafted yet</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-meta">
        <Button variant="outline" size="sm" onClick={draft} disabled={pending}>
          {pending && <Spinner />}
          {pending ? "Drafting…" : declined ? "Try drafting again" : "Draft from the library"}
          {!pending && cost && <span className="text-tertiary">{cost}</span>}
        </Button>
        <TextLink href={answersHref}>
          Write it, or ask an expert
        </TextLink>
      </div>
    </div>
  );
}
