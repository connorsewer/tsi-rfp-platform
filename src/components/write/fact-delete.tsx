"use client";

import { useRouter } from "next/navigation";
import { parseAsString, useQueryState } from "nuqs";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteFactAction, undoFactDeleteAction } from "@/app/content/facts/actions";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useUndo } from "@/components/shell/undo";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import type { FactEvidence } from "@/lib/evidence/load";
import { cn } from "@/lib/utils";

const LINK = cn(LINK_ALONE, "disabled:opacity-60");
/** D-539: the answers a fact that cannot be deleted lists before "Show N more", so a figure many answers state stays short on a phone. */
const FIRST_STATING = 3;

/**
 * D-539. "Delete fact" in a fact's panel, or why the fact cannot go: never a dead button. No confirm
 * step: the fact goes at once and the toast offers Undo, which puts back all that went with it.
 * D-551: a registry row a decision record replaced shows this alone, since nothing else on it is kept.
 */
export function FactDelete({ data }: { data: FactEvidence }) {
  const [allStating, setAllStating] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const [, setEv] = useQueryState("ev", parseAsString);
  const done = () => {
    clearEvidenceCache();
    router.refresh();
  };
  const remove = () =>
    start(async () => {
      const r = await withAdmin(() => deleteFactAction(data.fact.fact_id))();
      if (!r.ok || !r.batch) return void toast.error(r.message);
      const batch = r.batch;
      offer({
        message: r.message,
        undo: async () => {
          const u = await withAdmin(() => undoFactDeleteAction(batch))();
          done();
          return u;
        },
      });
      // The panel showed the fact that is gone, so it closes.
      void setEv(null);
      done();
    });

  const refused = data.delete_refused;
  if (!refused)
    return (
      <button type="button" onClick={remove} disabled={pending} className={cn(LINK, "self-start text-table")}>
        Delete fact
      </button>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-meta text-muted-foreground">{refused.why}</p>
      {refused.answers.length > 0 && (
        <ul aria-label="Library answers that state this fact" className="flex flex-col gap-1">
          {(allStating ? refused.answers : refused.answers.slice(0, FIRST_STATING)).map((a) => (
            <li key={a.id} className="min-w-0">
              <TextLink href={`/content/${a.id}`} className="line-clamp-2 text-table">
                {a.title}
              </TextLink>
            </li>
          ))}
        </ul>
      )}
      {!allStating && refused.answers.length > FIRST_STATING && (
        <button type="button" onClick={() => setAllStating(true)} className={cn(LINK, "self-start text-table")}>
          Show {refused.answers.length - FIRST_STATING} more
        </button>
      )}
    </div>
  );
}
