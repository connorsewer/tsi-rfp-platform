import type { Db } from "@/lib/domain/db";
import { drafterReads, drafterReadsWords } from "@/lib/draft/reads";
import { TextLink } from "@/components/tsi/text-link";

/**
 * D-194 3d (design audit C3): one sentence on what the drafts will read about the bid, appended
 * where the spend is asked for. "Kick-off" links to the form on Plan. Server-safe: no hooks.
 */
export function DrafterReads({ db, rfpId }: { db: Db; rfpId: string }) {
  const r = drafterReads(db, rfpId);
  if (!r) return null;
  const w = drafterReadsWords(r);
  return (
    <>
      {w.reads}
      {w.advice && (
        <>
          {" "}
          {w.advice.before}
          <TextLink inline href={`/rfps/${rfpId}/plan#kickoff-h`}>
            {w.advice.link}
          </TextLink>
          {w.advice.after}
        </>
      )}
    </>
  );
}
