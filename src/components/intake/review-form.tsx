"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import { INTAKE_REVIEW_OUTCOME, LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { classify, convert, review } from "@/app/intake/actions";

const SELECT = "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** Outcomes a person picks here. Conversion has its own form, because it needs a record. */
const OUTCOMES = INTAKE_REVIEW_OUTCOME.filter((o) => o !== "converted_to_rfp_opportunity" && o !== "pending");
const CLOSING = new Set(["deleted_untracked", "passed_before_zoho"]);

export interface ReviewFormProps {
  intake_event_id: string;
  actor_id: string;
  /** Prefills the convert form, so the system's reading stays visible next to the person's choice. */
  suggested: { rfp_name: string; issuer_name: string; line_of_business: string | null };
  already_reviewed: string | null;
  /** The classifier's recommended outcome, shown beside the choice and never preselected (WO-UI-12). */
  recommended_outcome?: string | null;
}

export function ReviewForm({ intake_event_id, actor_id, suggested, already_reviewed, recommended_outcome }: ReviewFormProps) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<null | "classify" | "review">(null);

  async function runClassify() {
    setError(null);
    setNotice(null);
    setPending("classify");
    const result = await classify(intake_event_id);
    setPending(null);
    if (!result.ok) setError(result.error ?? "Could not classify this item.");
    if (result.notice) setNotice(result.notice);
    router.refresh();
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!outcome) return;
    const formData = new FormData(event.currentTarget);
    setError(null);
    setNotice(null);
    setPending("review");
    const result = await review(formData);
    setPending(null);
    if (!result.ok) {
      setError(result.error ?? "Could not record the review.");
      return;
    }
    router.refresh();
  }

  const reasonRequired = CLOSING.has(outcome);

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={runClassify} disabled={pending !== null} aria-busy={pending === "classify"}>
          {pending === "classify" ? "Classifying…" : "Run classifier"}
        </Button>
        <ConvertDialog intake_event_id={intake_event_id} actor_id={actor_id} suggested={suggested} />
        <p className="text-sm text-muted-foreground">Classifying is optional. Every outcome below works without it.</p>
      </div>

      {notice && (
        <p role="status" className="rounded-sm border border-gov-amber/35 bg-gov-amber-tint px-3 py-2 text-sm text-gov-amber">
          {notice}
        </p>
      )}

      <form onSubmit={onSubmit} className="grid gap-4">
        <input type="hidden" name="intake_event_id" value={intake_event_id} />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="review_outcome">Outcome</Label>
            <select id="review_outcome" name="review_outcome" className={SELECT} value={outcome} onChange={(e) => setOutcome(e.target.value)} required>
              <option value="" disabled>
                Choose an outcome
              </option>
              {OUTCOMES.map((o) => (
                <option key={o} value={o}>{label(o)}</option>
              ))}
            </select>
            {recommended_outcome && OUTCOMES.includes(recommended_outcome as (typeof OUTCOMES)[number]) && (
              <span className="inline-flex h-5 w-fit items-center gap-1 rounded-xs border border-dashed border-border-strong bg-surface px-1.5 text-xs whitespace-nowrap text-muted-foreground">
                Suggested: {label(recommended_outcome).toLowerCase()}
              </span>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="reviewed_by">Reviewed by</Label>
            <Input id="reviewed_by" name="reviewed_by" defaultValue={actor_id} autoComplete="off" />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="reason">
            Reason{reasonRequired ? "" : <span className="ml-1 font-normal text-muted-foreground">(optional)</span>}
          </Label>
          <Textarea
            id="reason"
            name="reason"
            rows={3}
            required={reasonRequired}
            aria-required={reasonRequired ? "true" : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "review-error" : "reason-help"}
            placeholder={reasonRequired ? "Why this is not worth tracking." : "Anything the next person should know."}
          />
          <p id="reason-help" className="text-xs text-muted-foreground">
            {reasonRequired ? "Required: closing an item needs a reason on the record." : "Kept on the audit trail with your name."}
          </p>
        </div>
        {error && (
          <p id="review-error" role="alert" className="text-sm font-semibold text-gov-red">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={pending !== null || !outcome} aria-busy={pending === "review"}>
            {pending === "review" ? "Recording…" : "Record outcome"}
          </Button>
          {!outcome && <span className="text-sm text-muted-foreground">Choose an outcome to record it.</span>}
          {already_reviewed && <span className="text-sm text-muted-foreground">Currently recorded as {label(already_reviewed).toLowerCase()}.</span>}
        </div>
      </form>
    </div>
  );
}

/** Conversion is the one outcome that creates a record, so it asks for the record's fields. */
function ConvertDialog({ intake_event_id, actor_id, suggested }: Omit<ReviewFormProps, "already_reviewed">) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const router = useRouter();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    setPending(true);
    const result = await convert(formData);
    setPending(false);
    if (!result.ok) {
      setError(result.error ?? "Could not convert this item.");
      return;
    }
    setOpen(false);
    router.push(`/rfps/${result.rfp_id}`);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>Convert to RFP</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Convert to an RFP</DialogTitle>
          <DialogDescription>
            Prefilled from the classification. Correct anything that is wrong — what you submit is what the record says.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <input type="hidden" name="intake_event_id" value={intake_event_id} />
          <div className="grid gap-1.5">
            <Label htmlFor="rfp_name">RFP name</Label>
            <Input id="rfp_name" name="rfp_name" defaultValue={suggested.rfp_name} required aria-required="true" autoComplete="off" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="issuer_name">Issuer</Label>
              <Input id="issuer_name" name="issuer_name" defaultValue={suggested.issuer_name} required aria-required="true" autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="solicitation_number">Solicitation number</Label>
              <Input id="solicitation_number" name="solicitation_number" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="line_of_business">Line of business</Label>
              <select id="line_of_business" name="line_of_business" className={SELECT} defaultValue={suggested.line_of_business ?? "ARM"}>
                {LINE_OF_BUSINESS.map((lob) => (
                  <option key={lob} value={lob}>{label(lob)}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="converted_by">Converted by</Label>
              <Input id="converted_by" name="converted_by" defaultValue={actor_id} autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="convert_reason">Why pursue a record</Label>
            <Textarea id="convert_reason" name="reason" rows={3} required aria-required="true" aria-describedby={error ? "convert-error" : undefined} />
          </div>
          {error && (
            <p id="convert-error" role="alert" className="text-sm font-semibold text-gov-red">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? "Converting…" : "Create the RFP"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
