"use client";

import { CircleCheck, History } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { SubNav } from "@/components/tsi/sub-nav";
import { cn } from "@/lib/utils";
import { ACTIVITY_PATH, locate, RFP_VIEWS, stageProgress, STAGES, type StageFacts } from "./stages";

export interface SubCounts {
  answers: number;
  sme: number;
  registry: number;
  requirements: number;
  /** Fields extraction couldn't find; the Fields segment reads "11 missing" (package.md). */
  fieldsMissing: number;
}

const SUB_COUNT: Record<string, keyof SubCounts> = {
  drafting: "answers",
  review: "sme",
  "drafting/registry": "registry",
  requirements: "requirements",
  extraction: "fieldsMissing",
};

const TAB =
  "flex h-10 shrink-0 snap-start items-center gap-1.5 border-b-2 px-2.5 text-table font-medium whitespace-nowrap transition-colors duration-(--dur-1) outline-none focus-visible:focus-ring focus-visible:-outline-offset-2";

/**
 * Flow review Phase 2 (FX-01). Nikki's stages in order: a check on the stages that are done, a
 * dot on the one the RFP is in, the stage on screen underlined, and the stage's views on the
 * right. Activity sits apart at the end: it is the record, not a step.
 */
export function StageBar({ rfpId, facts, counts, status }: { rfpId: string; facts: StageFacts; counts: SubCounts; status?: React.ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const rest = pathname.split("/").slice(3).filter(Boolean);
  const { stage: active, sub: activeSub } = locate(rest, search);
  const progress = STAGES.map((s) => stageProgress(s.key, facts));
  const here = progress.findIndex((p) => !p.done);
  const onActivity = rest[0] === ACTIVITY_PATH;
  // The RFP's full views (Files, Fields, Requirements) sit under no stage; their tabs stand in.
  const views = active ? (active.sub.length > 1 ? { label: `${active.label} views`, items: active.sub } : null) : activeSub ? { label: "The RFP", items: RFP_VIEWS } : null;
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-x-4 border-b border-border px-4 sm:px-6">
      <nav aria-label="Stages" className="-mb-px flex min-w-0 snap-x items-center gap-0.5 overflow-x-auto [scrollbar-width:none] max-sm:-mx-4 max-sm:px-2">
        <ol className="flex items-center gap-0.5">
          {STAGES.map((s, i) => {
            const on = s.key === active?.key;
            const p = progress[i];
            const isHere = i === here;
            return (
              <li key={s.key}>
                <Link
                  href={`/rfps/${rfpId}/${s.sub[0].path}`}
                  aria-current={on ? "page" : undefined}
                  data-stage={s.key}
                  title={`${s.about}${p.done ? " · done" : isHere ? " · the RFP is here" : ""}`}
                  className={cn(TAB, on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
                >
                  {p.done ? (
                    <CircleCheck aria-label="done" className="size-3.5 text-muted-foreground" />
                  ) : isHere ? (
                    <span aria-label="current stage" role="img" className="size-1.5 rounded-full bg-activity" />
                  ) : null}
                  {s.label}
                  {p.text && <span className="text-meta font-normal text-tertiary tabular-nums">{p.text}</span>}
                </Link>
              </li>
            );
          })}
        </ol>
        <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
        <Link
          href={`/rfps/${rfpId}/${ACTIVITY_PATH}`}
          aria-current={onActivity ? "page" : undefined}
          className={cn(TAB, "font-normal", onActivity ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          <History aria-hidden className="size-3.5" />
          Activity
        </Link>
      </nav>
      {/* Phones: the status line takes its own row, left-aligned; desktop keeps the #77 layout. */}
      {status && <div className="ml-auto flex min-w-64 flex-1 justify-end max-sm:ml-0 max-sm:min-w-0 max-sm:basis-full max-sm:justify-start max-sm:py-1.5">{status}</div>}
      {views && (
        <SubNav
          label={views.label}
          className={cn("mb-1 h-7 shrink-0 max-sm:mb-2 max-sm:ml-0 max-sm:max-w-full max-sm:shrink", status ? "ml-4" : "ml-auto")}
          items={views.items.map((v) => {
            const key = SUB_COUNT[v.path];
            const show = key && (key !== "fieldsMissing" || counts[key] > 0);
            return {
              href: `/rfps/${rfpId}/${v.path}`,
              active: activeSub?.path === v.path,
              label: (
                <>
                  {v.label}
                  {show && (
                    <span className="text-meta font-normal text-tertiary tabular-nums">
                      {counts[key]}
                      {key === "fieldsMissing" && " missing"}
                    </span>
                  )}
                </>
              ),
            };
          })}
        />
      )}
    </div>
  );
}
