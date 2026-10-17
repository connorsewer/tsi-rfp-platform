import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { OutsideWords } from "@/components/tsi/outside-words";
import { TextLink } from "@/components/tsi/text-link";
import type { OverviewAnalysis, OverviewBrief, OverviewVerdict } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { ScopeCite } from "./scope-cite";
import { SystemMark } from "./system-mark";

/**
 * D-193 section 1, D-206: where TSI stands, as the main column's first card. The one figure-size word
 * on the page is the person's decision (or the outcome once closed, or "Not yet recorded"), signed with
 * their avatar. The system's suggestion and read sit below it in their own well, marked as the system's
 * and dashed while nobody has decided, so the page never passes them off as anyone's decision.
 */
export function Decision({ verdict, closed, name, brief, analysis, rfpId }: { verdict: OverviewVerdict; closed: boolean; name: string; brief: OverviewBrief; analysis: OverviewAnalysis | null; rfpId: string }) {
  const system = verdict.system;
  return (
    // A card with no band: the decision word is its headline.
    <Card attrs={{ "aria-labelledby": "ov-decision" }} bodyClassName="flex flex-col gap-4 p-5 @xl:p-6">
      <BriefLine name={name} brief={brief} />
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
      {analysis && <AnalysisLine analysis={analysis} rfpId={rfpId} />}
    </Card>
  );
}

/**
 * D-251 Q1: the analysis is Decision's, so here it is one line with the way there: the eligibility
 * read, the risk level, "Open Decision". Nothing is shown that Decision does not show in full.
 */
function AnalysisLine({ analysis, rfpId }: { analysis: OverviewAnalysis; rfpId: string }) {
  const eligibility = analysis.dimensions.find((d) => d.key === "eligibility")?.level;
  const risk = analysis.dimensions.find((d) => d.key === "risk")?.level;
  const decision = `/rfps/${rfpId}/decision`;
  const tier = analysis.tier ? (analysis.tier.assigned ? `Support tier ${analysis.tier.assigned}` : "Support tier not assigned") : null;
  const themes = analysis.themes.length;
  // Decision owns the tier and the read; the plan owns the win themes. Each stays one link away from here.
  const items: React.ReactNode[] = [
    eligibility,
    risk && `Risk ${risk.toLowerCase()}`,
    analysis.stale && "Fields or gates changed since",
    tier && (
      <TextLink href={`${decision}#s-tier`} inline>
        {tier}
      </TextLink>
    ),
    themes > 0 && (
      <TextLink href={`/rfps/${rfpId}/plan`} inline>
        {themes} win {themes === 1 ? "theme" : "themes"}
      </TextLink>
    ),
    <TextLink key="open" href={decision} inline>
      Open Decision
    </TextLink>,
  ].filter(Boolean);
  return (
    <div className="flex items-baseline gap-2 border-t border-divider pt-3 text-table text-muted-foreground">
      <SystemMark />
      {/* The wrapper clips each line's first separator, so a wrapped line never starts or ends with a dot. */}
      <div className="min-w-0 overflow-hidden">
        <ul className="-ml-3 flex flex-wrap gap-y-0.5">
          {items.map((it, k) => (
            <li key={k} className="relative pl-3 before:absolute before:left-0 before:w-3 before:text-center before:content-['·']">
              {it}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * D-251 Q1: the brief is one line, led by the RFP's full name (the header cuts it to one line).
 * Rule 6, one fact one place: Due, the sister company and the type are the header's, so none is
 * repeated; the issuer shows only when the name does not already say it.
 */
function BriefLine({ name, brief }: { name: string; brief: OverviewBrief }) {
  const facts = brief.facts.filter((f) => f.label !== "Due");
  const issuer = brief.issuer && !name.toLowerCase().includes(brief.issuer.toLowerCase()) ? brief.issuer : null;
  return (
    <div id="ov-brief" className="flex flex-col gap-0.5">
      <p className="text-body font-semibold text-pretty">{name}</p>
      {brief.scope && (
        <OutsideWords from="the buyer’s" className="max-w-measure">
          <span className="text-table text-muted-foreground">{brief.scope.text}</span>
          {brief.scope.ev && (
            <>
              {" "}
              <ScopeCite ev={brief.scope.ev} file={brief.scope.file} locator={brief.scope.locator} />
            </>
          )}
        </OutsideWords>
      )}
      {(issuer || facts.length > 0) && (
        <p className="flex flex-wrap gap-x-3 text-table text-muted-foreground">
          {issuer && <span>{issuer}</span>}
          {facts.map((f) => (
            <span key={f.label} className="tabular-nums">
              {f.label} <span className="text-foreground">{f.value}</span>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
