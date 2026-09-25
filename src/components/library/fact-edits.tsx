"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Diff } from "@/components/export/changes-review";
import { Button } from "@/components/ui/button";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import type { FactEdit, FactEditGroup } from "@/lib/facts/edits";
import { DismissWhy } from "./inbox-review";

type Decide = (input: { ids: string[]; as: "accept" | "dismiss"; note?: string }) => Promise<{ ok: boolean; message: string; id?: string }>;

const DISMISS_REASONS = ["It's about a client, not TSI", "The answer is right as it is"] as const;

function TrustChip({ status }: { status: string }) {
  const e = encode("trust", status);
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} />;
}

/** One answer's edit: its words with the figure changed, and the two acts. */
function Row({ e, pending, busy, act }: { e: FactEdit; pending: boolean; busy: string | null; act: (ids: string[], as: "accept" | "dismiss", key: string, note?: string) => void }) {
  const [dismissing, setDismissing] = useState(false);
  const on = (key: string) => pending && busy === key;
  return (
    <li className="flex flex-col gap-2 border-t border-border py-3 first:border-t-0">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href={`/content/${e.content_item_id}`} className="text-table font-semibold text-pretty hover:underline focus-visible:focus-ring">
          {e.title}
        </Link>
        <TrustChip status={e.trust_status} />
      </p>
      <Diff parts={e.parts} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={pending && !on(`accept:${e.id}`)} pending={on(`accept:${e.id}`)} onClick={() => act([e.id], "accept", `accept:${e.id}`)}>
          Update
        </Button>
        {!dismissing && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDismissing(true)}>
            Dismiss
          </Button>
        )}
      </div>
      {dismissing && (
        <DismissWhy
          reasons={DISMISS_REASONS}
          pending={pending}
          pendingOn={(note) => on(`dismiss:${e.id}:${note}`)}
          onDismiss={(note) => act([e.id], "dismiss", `dismiss:${e.id}:${note}`, note)}
          onCancel={() => setDismissing(false)}
        />
      )}
    </li>
  );
}

function Group({ g, decide, onDone }: { g: FactEditGroup; decide: Decide; onDone: (ids: string[]) => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const act = (ids: string[], as: "accept" | "dismiss", key: string, note?: string) => {
    setBusy(key);
    start(async () => {
      const r = await decide({ ids, as, ...(note ? { note } : {}) });
      if (r.ok) {
        toast(r.message, r.id ? { action: { label: "Open", onClick: () => router.push(`/content/${r.id}`) } } : undefined);
        onDone(ids);
      } else toast.error(r.message);
      router.refresh();
    });
  };
  const n = g.edits.length;
  const said = g.stated.length === 1 ? g.stated[0] : `${g.stated.slice(0, -1).join(", ")} or ${g.stated.at(-1)}`;
  return (
    <li className="flex flex-col gap-1 border-t border-border py-4 first:border-t-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <p className="text-pretty">
          <Link href={`?ev=fact:${g.fact_id}`} scroll={false} className="text-table font-semibold hover:underline focus-visible:focus-ring">
            {g.label}
          </Link>
          <span className="text-meta text-muted-foreground">
            {" "}
            · {n === 1 ? "1 answer says" : `${n} answers say`} {said}. The registry says <span className="text-foreground tabular-nums">{g.value_text}</span>.
          </span>
        </p>
        {n > 1 && (
          <Button size="sm" variant="outline" disabled={pending && busy !== "all"} pending={pending && busy === "all"} onClick={() => act(g.edits.map((e) => e.id), "accept", "all")}>
            Update all {n}
          </Button>
        )}
      </div>
      <ul>
        {g.edits.map((e) => (
          <Row key={e.id} e={e} pending={pending} busy={busy} act={act} />
        ))}
      </ul>
    </li>
  );
}

/**
 * D-123. Library answers that state a registry fact differently, with the edit that brings each
 * in line. A person updates them, one or all, or dismisses one; an approved answer goes back to review.
 */
export function FactEdits({ groups, decide }: { groups: FactEditGroup[]; decide: Decide }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const shown = groups.map((g) => ({ ...g, edits: g.edits.filter((e) => !gone.has(e.id)) })).filter((g) => g.edits.length);
  if (!shown.length) return null;
  const total = shown.reduce((n, g) => n + g.edits.length, 0);
  return (
    <section aria-labelledby="fact-edits" className="flex flex-col gap-2">
      <h2 id="fact-edits" className="text-table font-semibold">
        Figures the registry says differently <span className="font-normal text-muted-foreground tabular-nums">{total}</span>
      </h2>
      <ul className="rounded-md border border-border bg-surface px-4">
        {shown.map((g) => (
          <Group key={g.fact_id} g={g} decide={decide} onDone={(ids) => setGone((s) => new Set([...s, ...ids]))} />
        ))}
      </ul>
    </section>
  );
}
