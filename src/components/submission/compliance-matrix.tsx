"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MatrixRow } from "@/lib/export/compliance-matrix";
import { cn } from "@/lib/utils";

/**
 * D-030. The compliance matrix under Readiness: open rows first, the rest behind "Show all".
 * An open instruction can be confirmed in place by saying where the response meets it.
 */
export function ComplianceMatrix({
  rfpId,
  rows,
  met,
  downloadHref,
  confirm,
}: {
  rfpId: string;
  rows: MatrixRow[];
  met: number;
  downloadHref: string;
  confirm: (rfp_id: string, requirement_id: string, how: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const [all, setAll] = useState(false);
  const open = rows.filter((r) => r.state !== "met");
  const shown = all ? [...open, ...rows.filter((r) => r.state === "met")] : open;
  if (rows.length === 0) return null;
  return (
    <details className="group/matrix mt-2 border-t border-border text-table" open={open.length > 0 && open.length <= 10}>
      <summary className="flex min-h-9 cursor-pointer items-center gap-2 rounded-xs outline-none select-none focus-visible:focus-ring">
        <span className="font-semibold">Compliance matrix</span>
        <span className="text-meta text-muted-foreground tabular-nums">
          {met} of {rows.length} met
        </span>
        <a href={downloadHref} className="ml-auto rounded-xs text-meta text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring" onClick={(e) => e.stopPropagation()}>
          Download .xlsx
        </a>
      </summary>
      <ul className="flex flex-col border-t border-border">
        {shown.map((r) => (
          <MatrixLine key={r.id} rfpId={rfpId} row={r} confirm={confirm} />
        ))}
        {shown.length === 0 && <li className="py-2 text-muted-foreground">Every row is met.</li>}
      </ul>
      {open.length < rows.length && (
        <button type="button" className="w-full border-t border-border py-1.5 text-left text-link outline-none focus-visible:focus-ring" onClick={() => setAll((v) => !v)}>
          {all ? "Show only open rows" : `Show all ${rows.length}`}
        </button>
      )}
    </details>
  );
}

function MatrixLine({ rfpId, row: r, confirm }: { rfpId: string; row: MatrixRow; confirm: (rfp_id: string, requirement_id: string, how: string) => Promise<{ ok: boolean; message: string }> }) {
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
          {r.type === "Instruction" && r.state === "open" && !editing && (
            <Button size="xs" variant="ghost" className="ml-1" onClick={() => setEditing(true)}>
              Confirm
            </Button>
          )}
        </span>
        {editing && (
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
            <Input value={how} onChange={(e) => setHow(e.target.value)} placeholder="Where the response meets it, e.g. Cover letter, page 2" className="h-7 min-w-0 flex-1 basis-60" autoFocus />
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
