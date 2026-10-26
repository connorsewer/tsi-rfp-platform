"use client";

import { markRecorded, useMoveOn } from "@/components/tsi/human-act";
import { useHeldKeys, useRestore, useUndo } from "@/components/shell/undo";
import { SubmitButton } from "@/components/tsi/submit-button";
import { bandFor } from "@/lib/draft/confidence";
import { monthDayTime } from "@/lib/format/date";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { IntakeDecisionFields, useIntakeDecision, type IntakeDecisionActions } from "@/components/intake/intake-decision";
import { label } from "@/components/rfp/labels";
import { Button } from "@/components/ui/button";
import type { RfpChoice } from "@/lib/intake/addenda";
import type { PersonChoice } from "@/lib/intake/intake-view";
import type { IntakeQueueItem } from "@/lib/today/detail";
import { cn } from "@/lib/utils";
import { ActBar, DetailScroll } from "./act-parts";
import { useZone } from "@/components/shell/zone";
import { Morph } from "@/components/tsi/morph";
import { RouteShare } from "@/components/intake/route-share";
import { RouteStatusLine } from "@/components/intake/route-status";
import type { RouteShare as RouteShareData } from "@/app/intake/actions";
import { FormError } from "@/components/tsi/form-error";
import { Copy } from "lucide-react";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { WorkbenchSection } from "@/components/tsi/workbench";

/**
 * classify_intake inline. Today walks the whole queue in place, oldest first, with the same
 * decision fields and actions as the Intake page (I-02). Nothing is preselected; the
 * classifier's reading, and the RFP an addendum names, are dashed marks.
 */
export function IntakeInlineForm({
  items: all,
  rfps,
  people,
  actorName,
  nextHref,
  head,
  actions,
  canAddPeople = false,
  routeAgain,
}: {
  items: IntakeQueueItem[];
  rfps: RfpChoice[];
  people: PersonChoice[];
  actorName: string;
  nextHref: string;
  head: React.ReactNode;
  actions: IntakeDecisionActions;
  canAddPeople?: boolean;
  /** D-176: a fresh link and note for an item already routed. */
  routeAgain?: (id: string) => Promise<{ ok: boolean; error?: string; share?: RouteShareData }>;
}) {
  const zone = useZone();
  const ids = useId();
  const [currentId, setCurrentId] = useState(all[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // D-176: after routing, the note to send stays in place of the form until the person moves on.
  const [shared, setShare] = useState<{ share: RouteShareData; last: boolean } | null>(null);
  const router = useRouter();
  const { hold } = useUndo();
  // D-100: a recorded item leaves the queue at once and waits for Undo; the next one down takes its place.
  const heldKeys = useHeldKeys();
  const items = all.filter((i) => !heldKeys.includes(`intake:${i.id}`));
  const index = Math.max(0, items.findIndex((i) => i.id === currentId));
  const item = items[index] ?? null;
  const d = useIntakeDecision(item);
  const restore = (v: { id: string; state: ReturnType<typeof d.snapshot> }) => {
    setCurrentId(v.id);
    d.restore(v.state);
    setError(null);
  };
  const moveOn = useMoveOn(restore);
  useRestore("intake:*", restore);

  function pick(next: IntakeQueueItem | null) {
    setCurrentId(next?.id ?? "");
    d.reset(next);
    setError(null);
  }
  // After a record (Ctrl+Enter included) the next item is the visible outcome, so focus lands on its row
  // rather than dropping to the page; the toast says what was recorded.
  const list = useRef<HTMLOListElement>(null);
  const refocus = useRef(false);
  function nextItem(next: IntakeQueueItem) {
    refocus.current = true;
    pick(next);
  }
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    list.current?.querySelector<HTMLElement>('button[aria-current="true"]')?.focus({ preventScroll: true });
  }, [currentId]);

  if (shared) {
    const next = () => {
      setShare(null);
      if (shared.last) {
        markRecorded();
        router.replace(nextHref, { scroll: false });
        return;
      }
      const rest = items.filter((i) => i.id !== item?.id);
      pick(rest[Math.min(index, rest.length - 1)] ?? null);
      router.refresh();
    };
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DetailScroll>
          {head}
          <div className="mt-5">
            <RouteShare share={shared.share}>
              <Button type="button" variant="outline" onClick={next}>
                {shared.last ? "Done" : "Next item"}
              </Button>
            </RouteShare>
          </div>
        </DetailScroll>
      </div>
    );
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
        const rest = items.filter((i) => i.id !== item.id);
        // A review is held for Undo. Creating an RFP, adding files to one, or routing (D-176: it hands back a note to send) is written now.
        if (!d.converting && !d.adding && !d.routing) {
          const commit = d.prepare(actions, item.id);
          const what = d.routing ? `Routed to ${people.find((p) => p.person_id === d.owner)?.name ?? "them"}` : `${d.outcomeLabel}: ${item.subject}`;
          const data = { id: item.id, state: d.snapshot() };
          const run = async () => {
            const r = await commit();
            return { ok: r.ok, message: r.ok ? "" : (r.error ?? "The outcome wasn't recorded.") };
          };
          if (rest.length === 0) {
            moveOn.record(run, { what, data });
            return;
          }
          hold({ key: `intake:${item.id}`, message: what, back: `${window.location.pathname}${window.location.search}`, data, commit: run });
          nextItem(rest[Math.min(index, rest.length - 1)]);
          return;
        }
        start(async () => {
          const r = await d.submit(actions, item.id);
          if (!r.ok) {
            setError(r.error ?? "The outcome wasn't recorded.");
            return;
          }
          if (d.routing) {
            if (r.share) setShare({ share: r.share, last: rest.length === 0 });
            else toast(r.notice ?? "Routed.");
            if (!r.share) {
              if (rest.length === 0) {
                markRecorded();
                router.replace(nextHref, { scroll: false });
              } else nextItem(rest[Math.min(index, rest.length - 1)]);
            }
            return;
          }
          toast(d.converting ? `Created ${d.name.trim()} as ${actorName}` : `Added to ${rfps.find((x) => x.rfp_id === d.rfp)?.rfp_name ?? "the RFP"} as ${actorName}`, {
            description: "The files moved into its package.",
            action: r.rfp_id ? { label: "Open", onClick: () => router.push(`/rfps/${r.rfp_id}`) } : undefined,
          });
          if (rest.length === 0) {
            markRecorded();
            router.replace(nextHref, { scroll: false });
            return;
          }
          nextItem(rest[Math.min(index, rest.length - 1)]);
          router.refresh();
        });
      }}
    >
      <DetailScroll>
        {head}
        <ol ref={list} aria-label="Intake items" className="mt-5 flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border">
          {items.map((it, i) => {
            const on = it.id === item.id;
            return (
              <li key={it.id}>
                <button
                  type="button"
                  aria-current={on ? "true" : undefined}
                  onClick={() => pick(it)}
                  className={cn(
                    "flex w-full items-baseline gap-3 px-3 py-2 text-left text-table outline-none transition-colors duration-(--dur-1) focus-visible:focus-ring focus-visible:-outline-offset-2",
                    on ? "row-selected" : "hover:bg-surface-hover",
                  )}
                >
                  <span className="w-4 shrink-0 text-meta text-muted-foreground tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{it.subject}</span>
                  <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{monthDayTime(it.received, zone)}</span>
                </button>
              </li>
            );
          })}
        </ol>

        {/* P-2: the form is titled by the one item it records, so it can't read as a decision on all of them. */}
        <WorkbenchSection
          id={`${ids}-item`}
          title={item.subject}
          aside={items.length > 1 ? <span className="shrink-0 text-meta text-muted-foreground tabular-nums">Item {index + 1} of {items.length}</span> : undefined}
          className="mt-5 gap-4"
        >
          <div className="flex flex-col gap-1">
            <p className="text-table text-muted-foreground">
              {label(item.channel)}
              {item.sender ? ` · ${item.sender}` : ""}
              {item.senderEmail ? ` <${item.senderEmail}>` : ""}
              {item.portal ? ` · ${item.portal}` : ""} · received {monthDayTime(item.received, zone)} ·{" "}
              <Link href={`/intake/${item.id}`} className="prose-link focus-visible:focus-ring">
                Open in Intake
              </Link>
            </p>
            {item.duplicateOf && (
              <p className="flex items-start gap-1.5 text-table text-pretty text-muted-foreground">
                <Copy aria-hidden className="mt-[0.2em] size-[1em] shrink-0" />
                Looks like a duplicate of an earlier item. Check before converting.
              </p>
            )}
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
                <span className="text-muted-foreground">Not read by Signet yet. Route it by hand; nothing waits on the read.</span>
              )}
            </dd>
            <dt className="text-meta text-muted-foreground">Files</dt>
            <dd className="min-w-0 break-words">
              {/* Each file opens, as it does on the Intake item. */}
              {item.files.length ? (
                item.files.map((f, i) => (
                  <span key={f.checksum}>
                    {i > 0 && ", "}
                    <a href={`/intake/${item.id}/file/${f.checksum}`} target="_blank" rel="noopener noreferrer" className={LINK_ALONE}>
                      {f.name}
                    </a>
                  </span>
                ))
              ) : (
                <span className="text-muted-foreground">None attached</span>
              )}
            </dd>
            {item.notes && (
              <>
                <dt className="text-meta text-muted-foreground">Notes</dt>
                <dd className="min-w-0 whitespace-pre-line text-pretty">{item.notes}</dd>
              </>
            )}
          </dl>

          {item.route && <RouteStatusLine route={item.route} routeAgain={routeAgain} />}
          <IntakeDecisionFields id={ids} state={d} item={item} rfps={rfps} people={people} canAddPeople={canAddPeople} />
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
        </WorkbenchSection>
      </DetailScroll>
      <ActBar actor={actorName}>
        <SubmitButton missing={d.missing && `${d.missing}.`} pending={pending}>
          <Morph>{d.converting ? "Create the RFP" : d.adding ? "Add to the RFP" : "Record outcome"}</Morph>
          {items.length > 1 && <span className="font-normal opacity-70 tabular-nums">{index + 1} of {items.length}</span>}
        </SubmitButton>
        {items.length > 1 && (
          <Button type="button" variant="ghost" onClick={() => pick(items[(index + 1) % items.length])}>
            Skip for now
          </Button>
        )}
      </ActBar>
    </form>
  );
}
