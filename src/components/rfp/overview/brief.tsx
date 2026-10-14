import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { OutsideWords } from "@/components/tsi/outside-words";
import type { OverviewBrief, OverviewVerdict } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { ScopeCite } from "./scope-cite";
import { SystemMark } from "./system-mark";

/**
 * D-193 section 1, the one focal block: what this opportunity is (left) and where TSI stands on it
 * (right, on the subtle surface). C1: the one figure-size word on the page is the person's decision,
 * or the outcome once closed, or "Not yet recorded"; the system's suggestion is body-size beside it.
 */
export function Brief({ brief, verdict, closed }: { brief: OverviewBrief; verdict: OverviewVerdict; closed: boolean }) {
  // Change 9: with no scope from the buyer the left pane would hold two words, so the decision runs
  // full width and who it's for sits as one line under it. Due is the header's; it isn't repeated.
  const sparse = !brief.scope;
  const submitBy = brief.facts.find((f) => f.label === "Submit by");
  const line = sparse
    ? [
        brief.issuer,
        brief.kind,
        brief.crm && `CRM ${brief.crm}`,
        ...brief.facts.filter((f) => f.label !== "Due" && f !== submitBy).map((f) => `${f.label} ${f.value}`),
        submitBy ? `Submit by ${submitBy.value}` : "How to submit isn’t in the package yet",
      ].filter(Boolean)
    : null;
  return (
    <section aria-labelledby="ov-brief" className={cn("grid overflow-hidden rounded-md border border-border bg-surface", !sparse && "@4xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]")}>
      <h2 id="ov-brief" className="sr-only">
        The brief
      </h2>
      {!sparse && (
        <div className="flex min-w-0 flex-col gap-4 p-5 @xl:p-6">
          <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-table text-muted-foreground">
            <span className="text-body font-semibold text-foreground">{brief.issuer}</span>
            {brief.kind && <span>{brief.kind}</span>}
            {brief.crm && <span className="tabular-nums">CRM {brief.crm}</span>}
          </p>
          {brief.scope && (
            <OutsideWords from="the buyer’s" className="max-w-measure">
              <span className="font-reading text-reading text-foreground">{brief.scope.text}</span>
              {brief.scope.ev && (
                <>
                  {" "}
                  <ScopeCite ev={brief.scope.ev} file={brief.scope.file} locator={brief.scope.locator} />
                </>
              )}
            </OutsideWords>
          )}
          {brief.facts.length > 0 && (
            <dl className={cn("grid grid-cols-2 gap-x-5 gap-y-3 border-t border-border pt-4 @2xl:grid-cols-4", brief.scope && "mt-auto")}>
              {brief.facts.map((f) => (
                <div key={f.label} className="flex min-w-0 flex-col">
                  <dt className="text-meta text-muted-foreground">{f.label}</dt>
                  <dd className="line-clamp-2 text-body font-semibold text-pretty tabular-nums">
                    {f.value}
                  </dd>
                  {f.sub && <dd className="truncate text-meta text-muted-foreground tabular-nums">{f.sub}</dd>}
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
      <div className={cn("flex min-w-0 flex-col gap-3 bg-surface-subtle p-5 @xl:p-6", !sparse && "border-t border-border @4xl:border-t-0 @4xl:border-l")}>
        <div className="flex flex-col gap-0.5">
          <span className="text-meta text-muted-foreground">{closed ? "Outcome" : "Decision"}</span>
          <p className={cn("text-figure font-semibold text-balance", verdict.word === "Not yet recorded" && "text-muted-foreground")}>{verdict.word}</p>
          {verdict.by && <p className="text-table text-muted-foreground">{verdict.by}</p>}
          {line && <p className="mt-1 text-table text-pretty text-muted-foreground">{line.join(" · ")}</p>}
        </div>
        {verdict.system &&
          (verdict.system.pending ? (
            // DESIGN.md :312: an undecided suggestion keeps the dashed edge until a person decides.
            <div className="flex flex-col gap-1.5 rounded-sm border border-dashed border-border-strong bg-surface px-3 py-2.5">
              <SystemMark />
              <p className="text-body">{verdict.system.says}</p>
              <ConfidenceMeter value={verdict.system.confidence} showName />
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <SystemMark />
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
                <span>{verdict.system.says}</span>
                <ConfidenceMeter value={verdict.system.confidence} showName />
              </p>
            </div>
          ))}
        {verdict.read && (
          <div className="flex flex-col gap-1 border-t border-border pt-3">
            <span className="flex items-center gap-2">
              <SystemMark />
              <span className="text-meta text-muted-foreground">The system’s read</span>
            </span>
            <p className="max-w-measure text-table text-pretty">{verdict.read}</p>
          </div>
        )}
      </div>
    </section>
  );
}
