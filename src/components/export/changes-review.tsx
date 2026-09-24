"use client";

import { Check, LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ChangeRow, DiffPart } from "@/lib/export/changes-view";
import { RichBlocks } from "@/components/tsi/rich-text";

type Decide = (input: { change_id: string; decision: "accepted" | "rejected" }) => Promise<{ ok: boolean; message: string }>;

/** The document's words against the exported version: added words green, removed words struck. */
export function Diff({ parts }: { parts: DiffPart[] }) {
  return (
    <p className="text-[15px] leading-6 whitespace-pre-wrap text-pretty">
      {parts.map((p, i) =>
        p.kind === "add" ? (
          <ins key={i} className="rounded-[2px] bg-gov-supports-bg text-gov-supports no-underline">
            {p.text}
          </ins>
        ) : p.kind === "del" ? (
          <del key={i} className="rounded-[2px] bg-gov-contradicts-bg text-gov-contradicts line-through decoration-gov-contradicts/60">
            {p.text}
          </del>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

const noun = (r: ChangeRow) => (r.target_type === "content_item" ? "entry" : "answer");

function Outcome({ row }: { row: ChangeRow }) {
  if (row.decision === "accepted")
    return (
      <span className="text-[13px] text-gov-supports">
        Accepted{row.decided ? ` by ${row.decided}` : ""}
        {row.result_version ? `, saved as version ${row.result_version}` : ""}
      </span>
    );
  return <span className="text-[13px] text-muted-foreground">Rejected{row.decided ? ` by ${row.decided}` : ""}; the {noun(row)} kept its words</span>;
}

function ChangeCard({ row, decide, busy, onDecide }: { row: ChangeRow; decide: Decide; busy: boolean; onDecide: (id: string, run: () => Promise<void>) => void }) {
  const act = (decision: "accepted" | "rejected") =>
    onDecide(row.change_id, async () => {
      const r = await decide({ change_id: row.change_id, decision });
      if (r.ok) toast(r.message);
      else toast.error(r.message);
    });
  const from = row.base_version ? `version ${row.base_version}` : "a blank answer";
  return (
    <li className="flex flex-col gap-2 border-t border-border py-4 first:border-t-0">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link href={row.href} className="min-w-0 text-[13px] font-semibold hover:underline">
          {row.target_type === "response_item" ? `${row.label} · ` : ""}
          {row.question}
        </Link>
        <span className="text-xs text-muted-foreground">
          Edited from {from}
          {row.authors.length > 0 && ` · tracked by ${row.authors.join(", ")}`}
        </span>
      </div>
      <Diff parts={row.parts} />
      {row.current_text !== null && (
        <div className="rounded-sm border border-gov-unverified-border bg-gov-unverified-bg px-3 py-2 text-[13px] text-pretty">
          <p className="font-medium">The app moved on to version {row.current_version} after this copy was downloaded.</p>
          <p className="text-muted-foreground">Accepting saves the document&rsquo;s words on top as the next version; version {row.current_version} stays in the history. Its words now:</p>
          <div className="mt-1">
            <RichBlocks text={row.current_text} blockClassName="mb-2 last:mb-0" />
          </div>
        </div>
      )}
      {row.decision === "pending" ? (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => act("accepted")}>
            <Check aria-hidden className="size-3.5" />
            Accept
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => act("rejected")}>
            <X aria-hidden className="size-3.5" />
            Reject
          </Button>
          {busy && <LoaderCircle aria-hidden className="size-3.5 animate-spin text-muted-foreground" />}
        </div>
      ) : (
        <Outcome row={row} />
      )}
    </li>
  );
}

/**
 * The changes an uploaded document proposes, one per answer or entry. Each is accepted
 * or rejected on its own; accepting saves the next version under the person who accepted,
 * noting who tracked the edits in Word.
 */
export function ChangesReview({ rows, decide }: { rows: ChangeRow[]; decide: Decide }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const open = rows.filter((r) => r.decision === "pending");

  const onDecide = (id: string, run: () => Promise<void>) => {
    setBusy(id);
    start(async () => {
      await run();
      setBusy(null);
      router.refresh();
    });
  };

  const acceptAll = () => {
    setBusy("all");
    start(async () => {
      let saved = 0;
      for (const r of open) {
        const res = await decide({ change_id: r.change_id, decision: "accepted" });
        if (res.ok) saved++;
        else toast.error(res.message);
      }
      if (saved) toast(`${saved} ${saved === 1 ? "change" : "changes"} accepted and saved as new versions.`);
      setBusy(null);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {open.length > 1 && (
          <Button disabled={pending} aria-busy={busy === "all"} onClick={acceptAll}>
            {busy === "all" && <LoaderCircle aria-hidden className="animate-spin" />}
            Accept all {open.length}
          </Button>
        )}
        <span className="text-[13px] text-muted-foreground">
          {open.length === 0 ? "Every change has been decided." : `${open.length} of ${rows.length} still to decide. Nothing changes until it is accepted.`}
        </span>
      </div>
      <ul className="rounded-md border border-border bg-surface px-4">
        {rows.map((row) => (
          <ChangeCard key={row.change_id} row={row} decide={decide} busy={pending && (busy === row.change_id || busy === "all")} onDecide={onDecide} />
        ))}
      </ul>
    </div>
  );
}
