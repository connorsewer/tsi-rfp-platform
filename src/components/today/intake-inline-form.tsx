"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ENTITY } from "@/lib/domain/enums";
import { RFP_LINES, splitSuggestedLine } from "@/lib/rfp/entity";
import { CLOSING_OUTCOMES, INTAKE_OUTCOMES } from "@/lib/intake/outcomes";
import type { ActionResult } from "@/app/intake/actions";
import type { IntakeQueueItem } from "@/lib/today/detail";
import { cn } from "@/lib/utils";
import { ActBar, DetailScroll } from "./act-parts";

const CONVERT = "convert";
const OUTCOMES = [...INTAKE_OUTCOMES, { value: CONVERT, label: "Convert to an RFP" }] as const;
const SUGGESTED = "inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-[11px] font-normal whitespace-nowrap text-muted-foreground";
const SELECT = "h-8 w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * classify_intake inline. The Intake page records one item at a time with OutcomeForm
 * and ConvertSheet; Today walks the whole queue in place, oldest first, and posts each
 * item to the same `review` and `convert` actions under the same field names. Nothing
 * is preselected; the classifier's reading, when there is one, is a dashed mark.
 */
export function IntakeInlineForm({
  items,
  actorName,
  nextHref,
  head,
  review,
  convert,
}: {
  items: IntakeQueueItem[];
  actorName: string;
  nextHref: string;
  head: React.ReactNode;
  review: (formData: FormData) => Promise<ActionResult>;
  convert: (formData: FormData) => Promise<ActionResult>;
}) {
  const ids = useId();
  const [currentId, setCurrentId] = useState(items[0]?.id ?? "");
  const [outcome, setOutcome] = useState("");
  const [reason, setReason] = useState("");
  const [name, setName] = useState(items[0]?.convert.rfp_name ?? "");
  const [issuer, setIssuer] = useState(items[0]?.convert.issuer_name ?? "");
  const [solicitation, setSolicitation] = useState("");
  const [lob, setLob] = useState(splitSuggestedLine(items[0]?.suggestedLob).lob);
  const [entity, setEntity] = useState<string>(splitSuggestedLine(items[0]?.suggestedLob).entity);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  // A recorded item leaves the queue on refresh; the next one down takes its place.
  const index = Math.max(0, items.findIndex((i) => i.id === currentId));
  const item = items[index] ?? null;

  function pick(next: IntakeQueueItem | null) {
    setCurrentId(next?.id ?? "");
    setOutcome("");
    setReason("");
    setName(next?.convert.rfp_name ?? "");
    setIssuer(next?.convert.issuer_name ?? "");
    setSolicitation("");
    const split = splitSuggestedLine(next?.suggestedLob);
    setLob(split.lob);
    setEntity(split.entity);
    setError(null);
  }

  const converting = outcome === CONVERT;
  const closing = CLOSING_OUTCOMES.includes(outcome);
  const missing = !outcome
    ? "Choose an outcome"
    : converting
      ? !name.trim()
        ? "Name the RFP"
        : !issuer.trim()
          ? "Name the issuer"
          : !lob
            ? "Pick a line of business"
            : !reason.trim()
              ? "Say why this needs a record"
              : null
      : closing && !reason.trim()
        ? "Say why it's closed"
        : null;

  if (!item) return null;

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("intake_event_id", item.id);
        fd.set("reason", reason.trim());
        if (converting) {
          fd.set("rfp_name", name.trim());
          fd.set("issuer_name", issuer.trim());
          fd.set("solicitation_number", solicitation.trim());
          fd.set("line_of_business", lob);
          fd.set("entity", entity);
        } else {
          fd.set("review_outcome", outcome);
        }
        setError(null);
        start(async () => {
          const r = converting ? await convert(fd) : await review(fd);
          if (!r.ok) {
            setError(r.error ?? "The outcome wasn't recorded.");
            return;
          }
          const rest = items.filter((i) => i.id !== item.id);
          if (converting) {
            toast(`Created ${name.trim()} as ${actorName}`, {
              description: "The files moved into its package.",
              action: r.rfp_id ? { label: "Open", onClick: () => router.push(`/rfps/${r.rfp_id}`) } : undefined,
            });
          } else {
            toast(`${OUTCOMES.find((o) => o.value === outcome)?.label} recorded as ${actorName}`, { description: item.subject });
          }
          if (rest.length === 0) {
            router.replace(nextHref, { scroll: false });
            return;
          }
          pick(rest[Math.min(index, rest.length - 1)]);
          router.refresh();
        });
      }}
    >
      <DetailScroll>
        {head}
        <ol aria-label="Intake items" className="mt-[18px] flex flex-col gap-1.5">
          {items.map((it, i) => {
            const on = it.id === item.id;
            return (
              <li key={it.id}>
                <button
                  type="button"
                  aria-current={on ? "true" : undefined}
                  onClick={() => pick(it)}
                  className={cn(
                    "flex w-full items-baseline gap-3 rounded-sm border px-3 py-2 text-left text-[13px]",
                    on ? "border-activity bg-selection" : "border-border hover:bg-surface-hover",
                  )}
                >
                  <span className="w-4 shrink-0 text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{it.subject}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when(it.received)}</span>
                </button>
              </li>
            );
          })}
        </ol>

        <section aria-labelledby={`${ids}-item`} className="mt-5 flex max-w-2xl flex-col gap-4 border-t border-border pt-4">
          <div className="flex flex-col gap-1">
            <p id={`${ids}-item`} className="text-[13px] text-muted-foreground">
              {label(item.channel)}
              {item.sender ? ` · ${item.sender}` : ""}
              {item.senderEmail ? ` <${item.senderEmail}>` : ""}
              {item.portal ? ` · ${item.portal}` : ""} · received {when(item.received)}
            </p>
            {item.duplicateOf && <p className="text-[13px] text-gov-unverified">Looks like a duplicate of an earlier item. Check before converting.</p>}
          </div>

          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
            <dt className="text-xs text-muted-foreground">System read</dt>
            <dd className="min-w-0 text-pretty">
              {item.rationale ? (
                <>
                  {item.rationale}
                  {item.classification && <span className="text-muted-foreground"> ({label(item.classification).toLowerCase()}{item.confidence != null ? `, confidence ${item.confidence.toFixed(2)}` : ""})</span>}
                </>
              ) : (
                <span className="text-muted-foreground">Not classified. Route it by hand; the classifier runs from Intake.</span>
              )}
            </dd>
            <dt className="text-xs text-muted-foreground">Files</dt>
            <dd className="min-w-0 break-words">{item.files.length ? item.files.join(", ") : <span className="text-muted-foreground">None attached</span>}</dd>
            {item.notes && (
              <>
                <dt className="text-xs text-muted-foreground">Notes</dt>
                <dd className="min-w-0 whitespace-pre-line text-pretty">{item.notes}</dd>
              </>
            )}
          </dl>

          <fieldset>
            <legend className={LEGEND}>Outcome</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {OUTCOMES.map((o) => (
                <label key={o.value} className={choiceClass(outcome === o.value)}>
                  <input type="radio" name="today_intake_outcome" value={o.value} checked={outcome === o.value} onChange={() => setOutcome(o.value)} className={RADIO} />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.value === item.suggestedOutcome && <span className={SUGGESTED}>suggested</span>}
                </label>
              ))}
            </div>
          </fieldset>

          {converting && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>RFP name</span>
                <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8" autoComplete="off" />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>Issuer</span>
                <Input value={issuer} onChange={(e) => setIssuer(e.target.value)} className="h-8" autoComplete="off" />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={`${FIELD_LABEL} flex items-center gap-2`}>
                  Line of business {!!lob && lob === item.suggestedLob && <span className={SUGGESTED}>suggested</span>}
                </span>
                <select value={lob} onChange={(e) => setLob(e.target.value)} className={SELECT}>
                  <option value="" disabled>
                    Choose one
                  </option>
                  {RFP_LINES.map((l) => (
                    <option key={l} value={l}>
                      {label(l)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>Entity</span>
                <select value={entity} onChange={(e) => setEntity(e.target.value)} className={SELECT}>
                  {ENTITY.map((x) => (
                    <option key={x} value={x}>
                      {label(x)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>
                  Solicitation number <span className="font-normal text-muted-foreground">(optional)</span>
                </span>
                <Input value={solicitation} onChange={(e) => setSolicitation(e.target.value)} className="h-8 font-mono" autoComplete="off" />
              </label>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
              {converting ? "Why this needs a record" : "Reason"} {!converting && !closing && <span className="font-normal text-muted-foreground">(optional)</span>}
            </label>
            <p className={HELP}>{converting ? "Goes on the audit trail with the new RFP." : closing ? "Required when you close an item." : "Kept on the record with your name."}</p>
            <Textarea
              id={`${ids}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              className="min-h-14"
              placeholder={converting ? "Inside ARM's footprint and the questions deadline is next week" : closing ? "Why this isn't worth tracking" : "Anything the next person should know"}
            />
          </div>
          {error && (
            <p role="alert" className="text-[13px] text-pretty text-gov-contradicts">
              {error}
            </p>
          )}
        </section>
      </DetailScroll>
      <ActBar actor={actorName}>
        {missing && <span className="text-xs text-muted-foreground">{missing}</span>}
        {items.length > 1 && (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => pick(items[(index + 1) % items.length])}>
            Skip for now
          </Button>
        )}
        <Button type="submit" data-primary-act disabled={!!missing || pending} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          {converting ? "Create the RFP" : "Record outcome"}
          {items.length > 1 && <span className="font-normal opacity-70 tabular-nums">{index + 1} of {items.length}</span>}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
      </ActBar>
    </form>
  );
}
