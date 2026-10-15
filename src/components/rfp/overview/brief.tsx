import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { OutsideWords } from "@/components/tsi/outside-words";
import type { OverviewBrief, OverviewVerdict } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { ScopeCite } from "./scope-cite";
import { SystemMark } from "./system-mark";

/**
 * D-193 section 1, D-206: where TSI stands, as the main column's first card. The one figure-size word
 * on the page is the person's decision (or the outcome once closed, or "Not yet recorded"), signed with
 * their avatar. The system's suggestion and read sit below it in their own well, marked as the system's
 * and dashed while nobody has decided, so the page never passes them off as anyone's decision.
 */
export function Decision({ verdict, closed }: { verdict: OverviewVerdict; closed: boolean }) {
  const system = verdict.system;
  return (
    // A card with no band: the decision word is its headline.
    <Card attrs={{ "aria-labelledby": "ov-decision" }} bodyClassName="flex flex-col gap-4 p-5 @xl:p-6">
      <div className="flex flex-col gap-1">
        <h2 id="ov-decision" className="text-meta text-muted-foreground">
          {closed ? "Outcome" : "Decision"}
        </h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <p className={cn("text-figure-lg font-semibold text-balance", verdict.word === "Not yet recorded" && "text-muted-foreground")}>{verdict.word}</p>
          {verdict.by && (
            <p className="flex min-w-0 items-center gap-2 text-table text-muted-foreground">
              {verdict.signer && <Avatar name={verdict.signer.name} id={verdict.signer.id} size="lg" decorative />}
              <span className="min-w-0 text-pretty">{verdict.by}</span>
            </p>
          )}
        </div>
      </div>
      {(system || verdict.read) && (
        <div className="flex flex-col gap-2 rounded-sm border border-divider bg-surface-subtle px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="flex items-center gap-2">
              <SystemMark />
              <span className="text-meta text-muted-foreground">The system’s read</span>
            </span>
            {/* DESIGN.md: an undecided suggestion keeps the dashed edge until a person decides. */}
            {system?.pending && <span className="inline-flex h-5 items-center rounded-xs border border-dashed border-border-strong bg-surface px-1.5 text-label-xs font-medium text-muted-foreground">Suggested</span>}
            {system && <ConfidenceMeter value={system.confidence} showName className="ml-auto" />}
          </div>
          {system && <p className={cn("text-pretty", system.pending ? "text-body" : "text-table")}>{system.says}</p>}
          {verdict.read && <p className="max-w-measure text-table text-pretty text-muted-foreground">{verdict.read}</p>}
        </div>
      )}
    </Card>
  );
}

/**
 * D-193 section 1: what this opportunity is. The buyer's own scope sentence, marked as theirs, and
 * the facts people quote. Rule 6, one fact one place: Due and a sister company's name are the
 * header's, so neither is repeated here.
 */
export function Brief({ brief, entity }: { brief: OverviewBrief; entity?: string | null }) {
  const submitBy = brief.facts.some((f) => f.label === "Submit by");
  const facts = brief.facts.filter((f) => f.label !== "Due");
  const kind = brief.kind
    .split(" · ")
    .filter((k) => k !== entity)
    .join(" · ");
  return (
    <Card id="ov-brief" title="The brief" meta={brief.crm && <>CRM {brief.crm}</>} bodyClassName="flex flex-col gap-4 p-5 @xl:p-6">
      <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-table text-muted-foreground">
        <span className="text-body font-semibold text-foreground">{brief.issuer}</span>
        {kind && <span>{kind}</span>}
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
      {facts.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3 border-t border-divider pt-4 @2xl:grid-cols-4">
          {facts.map((f) => (
            <div key={f.label} className="flex min-w-0 flex-col">
              <dt className="text-meta text-muted-foreground">{f.label}</dt>
              <dd className="line-clamp-2 text-body font-semibold text-pretty tabular-nums">{f.value}</dd>
              {f.sub && <dd className="truncate text-meta text-muted-foreground tabular-nums">{f.sub}</dd>}
            </div>
          ))}
        </dl>
      )}
      {!submitBy && <p className="text-table text-muted-foreground">How to submit isn’t in the package yet</p>}
    </Card>
  );
}
