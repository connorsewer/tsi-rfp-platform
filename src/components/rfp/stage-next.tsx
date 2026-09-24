"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { waitingHref } from "./chain-line";
import { locate, stageProgress, STAGES, type StageFacts } from "./stages";

const FLOWING = new Set(["package", "decision", "plan", "export", "submission", "submission/debrief"]);

/**
 * Flow review Phase 2: every stage page ends by pointing at the next step, the way Today moves
 * to the next act. The act waiting on you wins when it lives somewhere else; otherwise, once
 * this stage is done, the next stage. Nothing shows while there is still work on this page.
 */
export function StageNext({ rfpId, facts, waiting }: { rfpId: string; facts: StageFacts; waiting: { title: string; href: string } | null }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const rest = pathname.split("/").slice(3).filter(Boolean);
  // Pages that run edge to edge (Answers, Fields, Requirements, SME questions, Activity) keep their
  // own list and footer; the line follows the pages that read top to bottom.
  if (!FLOWING.has(rest.join("/"))) return null;
  const { stage } = locate(rest, search);
  let next: { lead: string; title: string; href: string } | null = null;
  if (waiting && waiting.href.split(/[?#]/)[0] !== pathname) {
    next = { lead: "Next for you", title: waiting.title, href: waitingHref(waiting.href, pathname) };
  } else if (stage && stageProgress(stage.key, facts).done) {
    const after = STAGES[STAGES.indexOf(stage) + 1];
    if (after) next = { lead: `${stage.label} is done. Next`, title: after.label, href: `/rfps/${rfpId}/${after.sub[0].path}` };
  }
  if (!next) return null;
  return (
    <nav aria-label="Next step" className="mx-auto mt-12 flex max-w-wide flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-table">
      <span className="text-muted-foreground">{next.lead}</span>
      <Link href={next.href} className="inline-flex items-center gap-1.5 rounded-xs font-medium text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
        {next.title}
        <ArrowRight aria-hidden className="size-3.5" />
      </Link>
    </nav>
  );
}
