"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Diff } from "@/components/export/changes-review";
import { Button } from "@/components/ui/button";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { DismissWhy } from "./inbox-review";
import { shortDate } from "./labels";
import type { EditProposal } from "@/lib/library/edit-proposals";

type Decide = (input: { proposal_id: string; as: "accept" | "dismiss"; note?: string }) => Promise<{ ok: boolean; message: string; id?: string }>;

function TrustChip({ status }: { status: string }) {
  const e = encode("trust", status);
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} />;
}

const DISMISS_REASONS = ["Only right for those RFPs", "The entry is right as it is"] as const;

/** "by Nikki Parker", "by Nikki Parker and Maya Chen", "by 3 people". */
const byWhom = (names: string[]) => (names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.length} people`);

function Proposal({ p, decide, onDone }: { p: EditProposal; decide: Decide; onDone: (id: string) => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [dismissing, setDismissing] = useState(false);
  // D-100: which act is running, so its button alone shows it.
  const [busy, setBusy] = useState<string | null>(null);
  const on = (key: string) => pending && busy === key;
  const act = (as: "accept" | "dismiss", note?: string) => {
    setBusy(note ? `${as}:${note}` : as);
    start(async () => {
      const r = await decide({ proposal_id: p.id, as, ...(note ? { note } : {}) });
      if (r.ok) {
        toast(r.message, r.id ? { action: { label: "Open", onClick: () => router.push(`/content/${r.id}`) } } : undefined);
        onDone(p.id);
      } else toast.error(r.message);
      router.refresh();
    });
  };

  return (
    <li className="flex flex-col gap-2 border-t border-border py-4 first:border-t-0">
      <div className="flex flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={`/content/${p.content_item_id}`} className="text-table font-semibold text-pretty hover:underline focus-visible:focus-ring">
            {p.title}
          </Link>
          <TrustChip status={p.trust_status} />
        </p>
        <p className="text-meta text-pretty text-muted-foreground">
          Changed in {p.answers} answers across {p.rfps} RFPs by {byWhom(p.by)}, last {shortDate(p.last_edit_at)}. Open until {shortDate(p.expires_at)}.
        </p>
      </div>

      <Diff parts={p.parts} />

      <p className="text-meta text-pretty text-muted-foreground">
        In{" "}
        {p.examples.map((e, i) => (
          <span key={e.requirement_id}>
            {i > 0 && ", "}
            <Link href={`/rfps/${e.rfp_id}/drafting?requirement=${e.requirement_id}`} className="hover:underline focus-visible:focus-ring">
              {e.rfp_name} {e.label}
            </Link>
          </span>
        ))}
        {p.answers > p.examples.length && `, and ${p.answers - p.examples.length} more`}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={pending && !on("accept")} pending={on("accept")} onClick={() => act("accept")}>
          Update the entry
        </Button>
        {!dismissing && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDismissing(true)}>
            Dismiss
          </Button>
        )}
      </div>
      {dismissing && <DismissWhy reasons={DISMISS_REASONS} pending={pending} pendingOn={(note) => on(`dismiss:${note}`)} onDismiss={(note) => act("dismiss", note)} onCancel={() => setDismissing(false)} />}
    </li>
  );
}

/**
 * AI plan 4.3. The same edit, made to a library entry's words in answers on more than one RFP,
 * offered back to that entry. A person updates the entry or dismisses it; nothing changes alone.
 */
export function RepeatedEdits({ proposals, decide }: { proposals: EditProposal[]; decide: Decide }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const shown = proposals.filter((p) => !gone.has(p.id));
  if (!shown.length) return null;
  return (
    <section aria-labelledby="repeated-edits" className="flex flex-col gap-2">
      <h2 id="repeated-edits" className="text-table font-semibold">
        Edits made on more than one RFP <span className="font-normal text-muted-foreground tabular-nums">{shown.length}</span>
      </h2>
      <ul className="rounded-md border border-border bg-surface px-4">
        {shown.map((p) => (
          <Proposal key={p.id} p={p} decide={decide} onDone={(id) => setGone((g) => new Set(g).add(id))} />
        ))}
      </ul>
    </section>
  );
}

/** When drafted answers were last compared with the words people left, and a way to do it now (free). */
export function CompareEditsLine({ at, compare }: { at: string | null; compare: () => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-tertiary">
      <span>{at ? `Edits to drafted answers last compared ${shortDate(at)}.` : "Edits to drafted answers haven't been compared yet."}</span>
      <button
        type="button"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            const r = await compare();
            if (r.ok) toast(r.message);
            else toast.error(r.message);
            router.refresh();
          })
        }
        className="rounded-xs text-link underline-offset-2 hover:underline focus-visible:focus-ring disabled:opacity-60"
      >
        {pending ? "Comparing…" : at ? "Compare again" : "Compare now"}
      </button>
    </p>
  );
}
