import { ArrowRight } from "lucide-react";
import { TextLink } from "@/components/tsi/text-link";
import { monthDay } from "@/lib/format/date";
import type { Finding } from "@/lib/rfp/overview";
import { AskAbout } from "./ask-about";
import { SystemMark } from "./system-mark";

/**
 * D-193 section 5: at most three open findings earlier runs stored, newest first, each with what it
 * rests on and the page that owns it. With none open the section isn't drawn (H6). Nothing here acts:
 * "Open" goes to the page where a person handles it, and "Ask about this" pins it to Ask (C8).
 */
export function Noticed({ rfpId, findings }: { rfpId: string; findings: Finding[] }) {
  if (!findings.length) return null;
  return (
    <section aria-labelledby="ov-noticed" className="flex flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <h2 id="ov-noticed" className="text-table font-semibold">
          What the system noticed
        </h2>
        <SystemMark />
      </div>
      <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface">
        {findings.map((f) => (
          <li key={f.key} className="flex flex-col gap-1.5 px-4 py-3 @xl:flex-row @xl:items-start @xl:justify-between @xl:gap-6">
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-body text-pretty">{f.text}</p>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
                {f.sources.map((s) => (
                  <span key={s} className="inline-flex h-5 items-center rounded-xs border border-border-strong px-1.5 text-label-xs font-normal whitespace-nowrap">
                    {s}
                  </span>
                ))}
                {f.at && <span className="tabular-nums">{monthDay(f.at)}</span>}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-4">
              <AskAbout rfpId={rfpId} findingKey={f.key} text={f.text} />
              <TextLink href={f.href} className="inline-flex items-center gap-1 text-table" aria-label={`Open ${f.where}`}>
                Open
                <ArrowRight aria-hidden className="size-3" />
              </TextLink>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
