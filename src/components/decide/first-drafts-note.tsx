import type { Db } from "@/lib/domain/db";
import { firstDraftsPreview } from "@/lib/draft/autopilot";
import { latestDraftingJob } from "@/lib/draft/batch";
import { drafterLive } from "@/lib/extract/jobs";
import { DrafterReads } from "@/components/write/drafter-reads";

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n)}`;
const qs = (n: number) => `${n} ${n === 1 ? "question" : "questions"}`;

/**
 * Beside Confirm tier and plan, what first drafts will cover and cost, before they run, and (D-194 3d) what they will
 * read about the bid. D-506 step 2: they may already be underway from the end of reading (D-519), before any decision; this says what is left.
 * Says nothing when first drafts are off.
 */
export async function FirstDraftsNote({ db, rfpId }: { db: Db; rfpId: string }) {
  const p = await firstDraftsPreview(db, rfpId);
  if (!p) return null;
  if (p.mode === "plan") {
    if (p.fits === 0) return <>{p.covered ? "The first-draft budget does not cover one draft, so no drafts start." : "The library covers none of the questions, so no drafts start; they go to experts."}</>;
    const rest = p.covered - p.fits;
    return (
      <>
        First drafts start on {qs(p.fits)}, about {usd(p.estimated_usd)} of the {usd(p.cap_usd)} budget
        {rest > 0 ? `; ${rest} more the library covers wait for Draft all, on Draft › Answers` : ""}.{p.gaps > 0 ? ` ${cap(qs(p.gaps))} the library has nothing for go to experts.` : ""}
        <span className="block"><DrafterReads db={db} rfpId={rfpId} /></span>
      </>
    );
  }
  if (drafterLive(latestDraftingJob(db, rfpId))) return <>Drafting is underway; Draft › Answers shows each draft and best guess as it lands.</>;
  if (p.fits === 0) return <>{p.covered + p.guesses ? "The first-draft budget for this RFP is used, so no more drafts start. Draft all, on Draft › Answers, drafts the rest." : "Every question has an answer, a best guess, or waits for an expert."}</>;
  const rest = p.covered + p.guesses - p.fits;
  const experts = p.gaps - p.guesses;
  return (
    <>
      First drafts cover {qs(p.fits)}, about {usd(p.estimated_usd)} of the {usd(p.cap_usd)} budget
      {p.guesses ? `, with a best guess for each one the library has nothing for` : ""}
      {rest > 0 ? `; ${rest} more wait for Draft all, on Draft › Answers` : ""}.{experts > 0 ? ` ${cap(qs(experts))} on pricing, legal or another expert subject wait for an expert.` : ""}
      <span className="block"><DrafterReads db={db} rfpId={rfpId} /></span>
    </>
  );
}

const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());
