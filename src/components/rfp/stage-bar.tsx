"use client";

import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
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
export function StageBar({ rfpId, facts, counts }: { rfpId: string; facts: StageFacts; counts: SubCounts }) {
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
                "flex h-9 items-center gap-1.5 border-b-2 px-2.5 text-[13px] font-medium whitespace-nowrap outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus",
                on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {p.done && <CircleCheck aria-label="done" className="size-3.5" />}
              {s.label}
              {p.text && <span className="text-xs font-normal text-tertiary tabular-nums">{p.text}</span>}
            </Link>
          );
        })}
      </nav>
      {active.sub.length > 1 && (
        <nav aria-label={`${active.label} views`} className="mb-1.5 ml-auto flex gap-0.5 rounded-sm bg-gray-100 p-0.5">
          {active.sub.map((v) => {
            const on = activeSub?.path === v.path;
            const key = SUB_COUNT[v.path];
            return (
              <Link
                key={v.path}
                href={`/rfps/${rfpId}/${v.path}`}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "inline-flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-xs font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-focus",
                  on ? "bg-surface text-foreground shadow-raised" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {v.label}
                {key && (key !== "fieldsMissing" || counts[key] > 0) && (
                  <span className="font-normal text-tertiary tabular-nums">
                    {counts[key]}
                    {key === "fieldsMissing" && " missing"}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
