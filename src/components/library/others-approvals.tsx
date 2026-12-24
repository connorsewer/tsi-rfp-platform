"use client";

import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/tsi/card";
import type { ApprovalBatch } from "@/lib/library/carry";

type Confirm = (input: { person_id: string; rfp_id: string; response_item_ids: string[] }) => Promise<{ ok: boolean; message: string }>;

const answers = (n: number) => (n === 1 ? "1 answer" : `${n} answers`);

function Batch({ b, summary, confirm }: { b: ApprovalBatch; summary: string; confirm: Confirm }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const onConfirm = () =>
    start(async () => {
      // Only the answers shown: one approved after the page loaded waits for the next look.
      const r = await confirm({ person_id: b.person_id, rfp_id: b.rfp_id, response_item_ids: b.items.map((i) => i.response_item_id) });
      if (r.ok) return void toast(r.message);
      toast.error(r.message);
      router.refresh();
    });
  return (
    <li className="flex flex-col gap-2 px-4 py-4">
      <div className="flex flex-col gap-0.5">
        <p className="text-table font-semibold text-pretty">
          {b.approver} approved {answers(b.items.length)} in{" "}
          <Link href={`/rfps/${b.rfp_id}/drafting`} className="hover:underline focus-visible:focus-ring">
            {b.rfp_short}
          </Link>
        </p>
        <p className="text-meta text-pretty text-muted-foreground">
          Confirm them and the library takes them under your name: {summary}.
        </p>
      </div>
      {open && (
        <ul className="flex flex-col text-meta sm:gap-1">
          {b.items.map((i) => (
            <li key={i.response_item_id} className="min-w-0">
              <Link href={`/rfps/${b.rfp_id}/drafting?requirement=${i.requirement_id}`} className="flex min-h-11 min-w-0 items-center gap-2 hover:underline focus-visible:focus-ring sm:min-h-0">
                <span className="shrink-0 tabular-nums text-muted-foreground">{i.label}</span>
                <span className="min-w-0 truncate">{i.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <Button size="sm" pending={pending} disabled={pending} onClick={onConfirm}>
          Confirm all
        </Button>
        <Button size="sm" variant="link" className="h-auto px-0" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide the questions" : "Show the questions"}
        </Button>
      </div>
    </li>
  );
}

/**
 * D-226 step 5. Answers approved on RFPs by people the library doesn't trust for them, which the
 * viewer could confirm: one row per person and RFP, confirmed all at once. Only the viewer's own
 * batches are shown, so every row is one they can confirm.
 */
export function OthersApprovals({ batches, summaries, confirm }: { batches: ApprovalBatch[]; summaries: string[]; confirm: Confirm }) {
  if (!batches.length) return null;
  return (
    <Card id="others-approvals" title="Approved by others" meta={batches.reduce((n, b) => n + b.items.length, 0)}>
      <ul className="divide-y divide-divider">
        {batches.map((b, i) => (
          <Batch key={`${b.approver_id}:${b.rfp_id}`} b={b} summary={summaries[i]} confirm={confirm} />
        ))}
      </ul>
    </Card>
  );
}
