"use client";

import { markRecorded } from "@/components/tsi/human-act";
import { bandFor } from "@/lib/draft/confidence";
import { monthDayTime } from "@/lib/format/date";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { IntakeDecisionFields, useIntakeDecision, type IntakeDecisionActions } from "@/components/intake/intake-decision";
import { label } from "@/components/rfp/labels";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import type { RfpChoice } from "@/lib/intake/addenda";
import type { PersonChoice } from "@/lib/intake/intake-view";
import type { IntakeQueueItem } from "@/lib/today/detail";
import { cn } from "@/lib/utils";
import { ActBar, DetailScroll } from "./act-parts";
import { Spinner } from "@/components/ui/spinner";

/**
 * classify_intake inline. Today walks the whole queue in place, oldest first, with the same
 * decision fields and actions as the Intake page (I-02). Nothing is preselected; the
 * classifier's reading, and the RFP an addendum names, are dashed marks.
 */
export function IntakeInlineForm({
  items,
  rfps,
  people,
  actorName,
  nextHref,
  head,
  actions,
}: {
  items: IntakeQueueItem[];
  rfps: RfpChoice[];
  people: PersonChoice[];
  actorName: string;
  nextHref: string;
  head: React.ReactNode;
  actions: IntakeDecisionActions;
}) {
  const ids = useId();
  const [currentId, setCurrentId] = useState(items[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  // A recorded item leaves the queue on refresh; the next one down takes its place.
  const index = Math.max(0, items.findIndex((i) => i.id === currentId));
  const item = items[index] ?? null;
  const d = useIntakeDecision(item);

  function pick(next: IntakeQueueItem | null) {
    setCurrentId(next?.id ?? "");
    d.reset(next);
    setError(null);
  }

  if (!item) return null;

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (d.missing || pending) return;
        setError(null);
        start(async () => {
          const r = await d.submit(actions, item.id);
          if (!r.ok) {
            setError(r.error ?? "The outcome wasn't recorded.");
            return;
          }
          const rest = items.filter((i) => i.id !== item.id);
          if (d.converting || d.adding) {
            toast(d.converting ? `Created ${d.name.trim()} as ${actorName}` : `Added to ${rfps.find((x) => x.rfp_id === d.rfp)?.rfp_name ?? "the RFP"} as ${actorName}`, {
              description: "The files moved into its package.",
              action: r.rfp_id ? { label: "Open", onClick: () => router.push(`/rfps/${r.rfp_id}`) } : undefined,
            });
          } else {
            toast(d.routing ? `Routed to ${people.find((p) => p.person_id === d.owner)?.name ?? "them"} as ${actorName}` : `${d.outcomeLabel} recorded as ${actorName}`, { description: item.subject });
          }
          if (rest.length === 0) {
            markRecorded();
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
        <ol aria-label="Intake items" className="mt-5 flex flex-col gap-1.5">
          {items.map((it, i) => {
            const on = it.id === item.id;
            return (
              <li key={it.id}>
                <button
                  type="button"
                  aria-current={on ? "true" : undefined}
                  onClick={() => pick(it)}
                  className={cn(
                    "flex w-full items-baseline gap-3 rounded-sm border px-3 py-2 text-left text-table",
                    on ? "border-activity bg-selection" : "border-border hover:bg-surface-hover",
                  )}
                >
                  <span className="w-4 shrink-0 text-meta text-muted-foreground tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{it.subject}</span>
                  <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{monthDayTime(it.received)}</span>
                </button>
              </li>
            );
          })}
        </ol>

        <section aria-labelledby={`${ids}-item`} className="mt-5 flex flex-col gap-4 border-t border-border pt-4">
          <div className="flex flex-col gap-1">
            <p id={`${ids}-item`} className="text-table text-muted-foreground">
              {label(item.channel)}
              {item.sender ? ` · ${item.sender}` : ""}
              {item.senderEmail ? ` <${item.senderEmail}>` : ""}
              {item.portal ? ` · ${item.portal}` : ""} · received {monthDayTime(item.received)}
            </p>
            {item.duplicateOf && <p className="text-table text-gov-unverified">Looks like a duplicate of an earlier item. Check before converting.</p>}
          </div>

          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-table">
            <dt className="text-meta text-muted-foreground">System read</dt>
            <dd className="min-w-0 text-pretty">
              {item.rationale ? (
                <>
                  {item.rationale}
                  {item.classification && <span className="text-muted-foreground"> ({label(item.classification).toLowerCase()}{item.confidence != null ? `, ${bandFor(item.confidence)} confidence` : ""})</span>}
                </>
              ) : (
                <span className="text-muted-foreground">Not read. Route it by hand; nothing waits on the classifier.</span>
              )}
            </dd>
            <dt className="text-meta text-muted-foreground">Files</dt>
            <dd className="min-w-0 break-words">{item.files.length ? item.files.join(", ") : <span className="text-muted-foreground">None attached</span>}</dd>
            {item.notes && (
              <>
                <dt className="text-meta text-muted-foreground">Notes</dt>
                <dd className="min-w-0 whitespace-pre-line text-pretty">{item.notes}</dd>
              </>
            )}
          </dl>

          <IntakeDecisionFields id={ids} state={d} item={item} rfps={rfps} people={people} />
          {error && (
            <p role="alert" className="text-table text-pretty text-gov-contradicts">
              {error}
            </p>
          )}
        </section>
      </DetailScroll>
      <ActBar actor={actorName}>
        {d.missing && <span className="text-meta text-muted-foreground">{d.missing}</span>}
        {items.length > 1 && (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => pick(items[(index + 1) % items.length])}>
            Skip for now
          </Button>
        )}
        <Button type="submit" data-primary-act disabled={!!d.missing || pending} aria-busy={pending}>
          {pending && <Spinner />}
          {d.converting ? "Create the RFP" : d.adding ? "Add to the RFP" : "Record outcome"}
          {items.length > 1 && <span className="font-normal opacity-70 tabular-nums">{index + 1} of {items.length}</span>}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
      </ActBar>
    </form>
  );
}
