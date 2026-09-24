"use client";

import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SubNav } from "@/components/tsi/sub-nav";
import { cn } from "@/lib/utils";
import { locate, stageProgress, STAGES, type StageFacts } from "./stages";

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

/** WO-UI-04. Package · Decide · Write · Submit · Activity, and the stage's sub-views as a segmented control on the right. */
export function StageBar({ rfpId, facts, counts, status }: { rfpId: string; facts: StageFacts; counts: SubCounts; status?: React.ReactNode }) {
  const pathname = usePathname();
  const rest = pathname.split("/").slice(3).filter(Boolean);
  const { stage: active, sub: activeSub } = locate(rest);
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-x-4 border-b border-border px-6">
      <nav aria-label="Stages" className="-mb-px flex min-w-0 gap-0.5 overflow-x-auto">
        {STAGES.map((s) => {
          const on = s.key === active.key;
          const p = stageProgress(s.key, facts);
          return (
            <Link
              key={s.key}
              href={`/rfps/${rfpId}/${s.sub[0]?.path ?? s.segments[0]}`}
              aria-current={on ? "page" : undefined}
              className={cn(
                "flex h-10 items-center gap-1.5 border-b-2 px-2.5 text-table font-medium whitespace-nowrap transition-colors duration-(--dur-1) outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus",
                on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {p.done && <CircleCheck aria-label="done" className="size-3.5" />}
              {s.label}
              {p.text && <span className="text-meta font-normal text-tertiary tabular-nums">{p.text}</span>}
            </Link>
          );
        })}
      </nav>
      {status && <div className="ml-auto flex min-w-0 flex-1 justify-end">{status}</div>}
      {active.sub.length > 1 && (
        <SubNav
          label={`${active.label} views`}
          className={cn("mb-1 h-7 shrink-0", status ? "ml-4" : "ml-auto")}
          items={active.sub.map((v) => {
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
