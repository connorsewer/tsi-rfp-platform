"use client";

import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Diff } from "@/components/export/changes-review";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/tsi/card";
import type { TakenVersion } from "@/lib/library/carry";
import { rfpLead, suggestionReason, UNDO_REASON } from "@/lib/library/owner-reason";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { shortDate } from "./labels";
import { TrustChip } from "./trust-chip";

type Undo = (input: { content_item_id: string; version: number }) => Promise<{ ok: boolean; message: string }>;
type SetOwner = (content_item_id: string, input: { owner_id: string | null; reason?: string }) => Promise<{ ok: boolean; message: string }>;

/** An added entry with no owner yet, and whom to suggest: the reason under the row's note. */
function NoOwner({ t, canWrite }: { t: TakenVersion; canWrite: boolean }) {
  const s = t.unowned?.suggestion;
  if (!t.unowned) return null;
  return (
    <p className="text-meta text-pretty text-muted-foreground">
      No expert yet.
      {s ? ` Suggested: ${s.name}${rfpLead(s) ? `, ${rfpLead(s)}` : s.backup ? `, backup ${s.backup}` : ""}.` : canWrite && (
        <>
          {" "}
          <Link href={`/content/${t.content_item_id}`} className={LINK_INLINE}>
            Assign one
          </Link>
        </>
      )}
    </p>
  );
}

function Taken({ t, undo, setOwner, canWrite }: { t: TakenVersion; undo: Undo; setOwner: SetOwner; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [owning, startOwning] = useTransition();
  const suggested = t.unowned?.suggestion;
  const makeOwner = () =>
    suggested &&
    startOwning(async () => {
      const r = await setOwner(t.content_item_id, { owner_id: suggested.person_id, reason: suggestionReason(suggested) });
      if (r.ok) toast(`${suggested.name} is now the owner.`, { action: { label: "Undo", onClick: () => void unOwn(suggested.name) } });
      else toast.error(r.message);
      router.refresh();
    });
  // The Undo on that toast: the entry goes back to no owner, with the reason on the record.
  const unOwn = async (name: string) => {
    const r = await setOwner(t.content_item_id, { owner_id: null, reason: UNDO_REASON });
    if (r.ok) toast(`${name} is no longer the owner.`);
    else toast.error(r.message);
    router.refresh();
  };
  const takeBack = () =>
    start(async () => {
      const r = await undo({ content_item_id: t.content_item_id, version: t.version });
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      router.refresh();
    });

  return (
    <li className="flex flex-col gap-2 px-4 py-4">
      <div className="flex flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={`/content/${t.content_item_id}`} title={t.title} className="line-clamp-2 text-table font-semibold text-pretty hover:underline focus-visible:focus-ring">
            {t.title}
          </Link>
          <TrustChip status={t.trust_status} />
        </p>
        <p className="text-meta text-pretty text-muted-foreground">
          {t.added ? "New entry" : `Version ${t.version}`}, approved by {t.by} as{" "}
          <Link href={`/rfps/${t.rfp_id}/drafting?requirement=${t.requirement_id}`} className="hover:underline focus-visible:focus-ring">
            {t.label} in {t.rfp_name}
          </Link>{" "}
          on {shortDate(t.at)}.{t.condition && ` Approved on the condition: ${t.condition}`}{t.client && ` The lines naming ${t.client} stayed on the RFP.`}{!t.current && (t.added && t.trust_status === "archived" ? " The entry is archived." : " The entry has changed since.")}
        </p>
      </div>
      <NoOwner t={t} canWrite={canWrite} />
      {open && <Diff parts={t.parts} />}
      <div className="flex flex-wrap items-center gap-4">
        <Button size="sm" variant="link" className="h-auto px-0" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {t.added ? (open ? "Hide the words" : "Show the words") : open ? "Hide the change" : "Show the change"}
        </Button>
        {canWrite && suggested && (
          <Button size="sm" variant="link" className="h-auto px-0" disabled={owning} pending={owning} onClick={makeOwner}>
            Make {suggested.name} the expert
          </Button>
        )}
        {canWrite && t.current && (
          <Button size="sm" variant="link" className="h-auto px-0" disabled={pending} pending={pending} onClick={takeBack}>
            Take back
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * D-226. Versions the library took from answers approved on RFPs by the entry's owners, in the
 * last month, and entries it added new from them (step 4). Each is already approved; the entry's
 * owner or a super admin can take one back, which puts the words from before back as a new
 * version, or archives an added entry.
 */
export function TakenFromRfps({ taken, undo, setOwner, canWrite }: { taken: TakenVersion[]; undo: Undo; setOwner: SetOwner; canWrite: boolean }) {
  if (!taken.length) return null;
  return (
    <Card id="taken-from-rfps" title="Taken from RFPs" meta={taken.length}>
      <ul className="divide-y divide-divider">
        {taken.map((t) => (
          <Taken key={`${t.content_item_id}:${t.version}`} t={t} undo={undo} setOwner={setOwner} canWrite={canWrite} />
        ))}
      </ul>
    </Card>
  );
}
