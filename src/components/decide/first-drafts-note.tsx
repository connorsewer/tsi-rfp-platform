import type { Db } from "@/lib/domain/db";
import { firstDraftsPreview } from "@/lib/draft/autopilot";
import { DrafterReads } from "@/components/write/drafter-reads";

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n)}`;
const qs = (n: number) => `${n} ${n === 1 ? "question" : "questions"}`;

/**
 * Gaps review small fix: beside Confirm tier and plan, what the first drafts it starts will cover
 * and cost, before they run, and (D-194 3d) what they will read about the bid. Says nothing when
 * confirming starts no drafts.
 */
export async function FirstDraftsNote({ db, rfpId }: { db: Db; rfpId: string }) {
  const p = await firstDraftsPreview(db, rfpId);
  if (!p) return null;
  if (p.fits === 0) return <>{p.covered ? "The first-draft budget doesn't cover one draft, so no drafts start." : "The library covers none of the questions, so no drafts start; they go to experts."}</>;
  const rest = p.covered - p.fits;
  return (
    <>
      First drafts start on {qs(p.fits)}, about {usd(p.estimated_usd)} of the {usd(p.cap_usd)} budget
      {rest > 0 ? `; ${rest} more the library covers wait for Draft all, on Draft › Answers` : ""}.{p.gaps > 0 ? ` ${qs(p.gaps).replace(/^./, (c) => c.toUpperCase())} the library has nothing for go to experts.` : ""}{" "}
      <DrafterReads db={db} rfpId={rfpId} />
    </>
  );
}
