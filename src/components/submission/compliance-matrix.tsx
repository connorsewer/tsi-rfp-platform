"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { useCanWrite } from "@/components/shell/who-can";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { MatrixRow } from "@/lib/export/compliance-matrix";
import type { Placement, PlacementState } from "@/lib/export/compliance-suggest";
import { howFrom } from "@/lib/export/placement-words";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";

/**
 * D-030. The compliance matrix under Readiness: open rows first, the rest behind "Show all".
 * An open instruction can be confirmed in place by saying where the response meets it.
 * D-121: a suggested place waits on the row; Use fills the field, and a person still confirms.
 */
type Act = (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
type Confirm = (rfp_id: string, requirement_id: string, how: string) => Promise<{ ok: boolean; message: string }>;

const LINK = cn(LINK_INLINE, "disabled:opacity-60");

export function ComplianceMatrix({
  rfpId,
  rows,
  met,
  downloadHref,
  confirm,
  placements,
  suggest,
}: {
  rfpId: string;
  rows: MatrixRow[];
  met: number;
  downloadHref: string;
  confirm: Confirm;
  placements: PlacementState;
  suggest: Act;
}) {
  const [all, setAll] = useState(false);
  const router = useRouter();
  // A viewer reads the matrix; confirming where an instruction is met is a writer's.
  const canWrite = useCanWrite();
  // While the suggestions are being found, read the page again now and then so they appear.
  useEffect(() => {
    if (!placements.running) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [placements.running, router]);
  // A link to the list (the Overview's Mandatory requirements met figure, Readiness's Open the list) opens it on its rows.
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const opened = () => {
      if (window.location.hash === "#s-matrix" && details.current) details.current.open = true;
    };
    opened();
    window.addEventListener("hashchange", opened);
    return () => window.removeEventListener("hashchange", opened);
  }, []);
  const open = rows.filter((r) => r.state !== "met");
  const shown = all ? [...open, ...rows.filter((r) => r.state === "met")] : open;
  if (rows.length === 0) return null;
  return (
    // The download sits beside the summary, not inside it, so it stays a link of its own and
    // shows with the matrix closed.
    <div id="s-matrix" className="relative mt-2 scroll-mt-4 border-t border-border text-table">
      <details ref={details} className="group/matrix" open={open.length > 0 && open.length <= 10}>
        <summary className="flex min-h-9 cursor-pointer items-center gap-2 rounded-xs pr-28 outline-none select-none focus-visible:focus-ring">
          <span className="font-semibold">Mandatory requirements</span>
          <span className="text-meta whitespace-nowrap text-muted-foreground tabular-nums">
            {met} of {rows.length} met
          </span>
        </summary>
        {canWrite && placements.open > 0 && <SuggestLine rfpId={rfpId} state={placements} suggest={suggest} />}
        <ul className="flex flex-col border-t border-border">
          {shown.map((r) => (
            <MatrixLine key={r.id} rfpId={rfpId} row={r} confirm={canWrite ? confirm : null} placement={canWrite ? (placements.suggested[r.id] ?? null) : null} none={canWrite && placements.none.includes(r.id)} />
          ))}
          {shown.length === 0 && <li className="py-2 text-muted-foreground">Every row is met.</li>}
        </ul>
        {open.length < rows.length && (
          <button type="button" className={cn(LINK_ALONE, "w-full border-t border-border py-1.5 text-left")} onClick={() => setAll((v) => !v)}>
            {all ? "Show only open rows" : `Show all ${rows.length}`}
          </button>
        )}
      </details>
      <a href={downloadHref} aria-label="Download the Excel file of mandatory requirements" className={cn(LINK_ALONE, "absolute top-2 right-0 text-meta pointer-coarse:after:hidden")}>
        Excel file
      </a>
    </div>
  );
}

function SuggestLine({ rfpId, state, suggest }: { rfpId: string; state: PlacementState; suggest: Act }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const found = Object.keys(state.suggested).length;
  const ask = (label: string) => (
    <button
      type="button"
      className={LINK}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await suggest(rfpId);
          if (!r.ok) toast.error(r.message);
          router.refresh();
        })
      }
    >
      {label}
    </button>
  );
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t border-border py-1.5 text-meta text-muted-foreground">
      {state.running ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-activity">
          <Spinner className="size-3.5" /> Finding where each instruction is met
        </span>
      ) : state.failed ? (
        <>
          <FormError inline quiet>{state.failed}</FormError> {ask("Try again")}
        </>
      ) : state.last_at ? (
        <>
          <span>{found ? `Places suggested for ${found} of ${state.open} open instructions. Check each before confirming.` : "No places found in the answers or documents."}</span> {ask("Suggest again")}
        </>
      ) : (
        ask("Suggest where each instruction is met")
      )}
    </p>
  );
}

function MatrixLine({ rfpId, row: r, confirm, placement, none }: { rfpId: string; row: MatrixRow; confirm: Confirm | null; placement: Placement | null; none: boolean }) {
  const router = useRouter();
  const [how, setHow] = useState("");
  const [editing, setEditing] = useState(false);
  const [pending, start] = useTransition();
  return (
    <li className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 border-b border-border py-2 last:border-b-0">
      <span className="font-mono text-meta text-muted-foreground">{r.ref}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="line-clamp-2 text-pretty" title={r.requirement}>
          {r.requirement}
        </span>
        <span className={cn("text-meta text-muted-foreground", r.state === "issue" && "text-gov-contradicts", r.state === "open" && "text-gov-unverified")}>
          {r.state === "met" ? `${r.where} · ${r.note}` : r.note}
          {r.limit ? ` · limit ${r.limit}` : ""}
          {confirm && r.type === "Instruction" && r.state === "open" && !editing && (
            <Button size="xs" variant="ghost" className="ml-1" onClick={() => setEditing(true)}>
              Confirm
            </Button>
          )}
        </span>
        {none && !placement && !editing && <span className="text-meta text-muted-foreground">No place found in the response yet</span>}
        {placement && !editing && (
          <span className="flex flex-wrap items-baseline gap-x-2 text-meta">
            <span className="min-w-0 text-pretty">
              <span className="text-muted-foreground">Suggested: </span>
              {placement.where}
              {placement.draft && <span className="text-muted-foreground"> (a draft, not approved yet)</span>}
              {placement.passage && <span className="text-muted-foreground"> · “{placement.passage}”</span>}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setHow(howFrom(placement));
                setEditing(true);
              }}
            >
              Use
            </Button>
          </span>
        )}
        {editing && confirm && (
          <form
            className="mt-1 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!how.trim() || pending) return;
              start(async () => {
                const res = await confirm(rfpId, r.id, how);
                if (!res.ok) return void toast.error(res.message);
                toast(res.message);
                setEditing(false);
                router.refresh();
              });
            }}
          >
            <Input value={how} onChange={(e) => setHow(e.target.value)} placeholder="Where the response meets it, for example Cover letter, page 2" className="h-7 min-w-0 flex-1 basis-60" autoFocus />
            <SubmitButton missing={how.trim() ? null : "Say where the response meets it."} pending={pending} keys={null} primary={false} variant="outline" className="h-6 gap-1 px-2 text-meta" hintClassName="order-last basis-full">
              Confirm
            </SubmitButton>
            <Button size="xs" type="button" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </form>
        )}
      </span>
    </li>
  );
}
