import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { OutsideWords } from "@/components/tsi/outside-words";
import { TextLink } from "@/components/tsi/text-link";
import { monthDay } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import { count } from "@/lib/format/count";
import type { RecordRow } from "@/components/rfp/on-record";
import type { OverviewAnalysis, OverviewBrief } from "@/lib/rfp/overview";
import { shownNow } from "@/lib/shell/team-features-on";
import { cn } from "@/lib/utils";
import { ScopeCite } from "./scope-cite";
import { SystemMark } from "./system-mark";

/**
 * D-193 section 1, DESIGN.md rules 3 and 4 (PR 4): what the RFP is and what stands on the record, as the "On the record"
 * card at the head of the side column. The recorded decision is history, so it is one signed row here, not the page's
 * lead (D-292). The system's read is Decision's (app-map, rule 6): one line under the decision, the suggestion leading
 * it while nobody has decided, and the way to Decision. The buyer's scope sentence sits on top, marked as theirs.
 */
export function Properties({
  record,
  brief,
  name,
  analysis,
  suggested,
  gatesTile,
  spend,
  rfpId,
}: {
  /** The RFP's facts on the record (`onRecord`): the exact deadline, the deal owner, the decision. */
  record: RecordRow[];
  brief: OverviewBrief;
  name: string;
  analysis: OverviewAnalysis | null;
  /** The system's pursue word while nobody has decided; null once a person has. */
  suggested: string | null;
  /** "Where it stands" draws the gates count, so the line leaves it out (rule 6). */
  gatesTile: boolean;
  /** AI spend: a quiet property, in full on Activity (unified plan, pushback). */
  spend: { usd: number; runs: number };
  rfpId: string;
}) {
  const due = record.find((r) => r.key === "due");
  const owner = record.find((r) => r.key === "owner");
  const decision = record.find((r) => r.key === "decision");
  // The brief's facts the record doesn't hold already: value, term, the buyer's dates, how to submit.
  const facts = brief.facts.filter((f) => f.label !== "Due");
  const issuer = brief.issuer && !name.toLowerCase().includes(brief.issuer.toLowerCase()) ? brief.issuer : null;
  return (
    <Card id="ov-record" title="On the record" bodyClassName="flex flex-col gap-3 p-4">
      {(brief.scope || issuer) && (
        <div id="ov-brief" className="flex flex-col gap-0.5 border-b border-divider pb-3">
          {issuer && <p className="text-table font-semibold">{issuer}</p>}
          {brief.scope && (
            <OutsideWords from="the buyer’s">
              <span className="text-table text-muted-foreground">{brief.scope.text}</span>
              {brief.scope.ev && (
                <>
                  {" "}
                  <ScopeCite ev={brief.scope.ev} file={brief.scope.file} locator={brief.scope.locator} />
                </>
              )}
            </OutsideWords>
          )}
        </div>
      )}
      <dl className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] gap-x-3 gap-y-2 text-table">
        {due && <Row label={due.label} muted={due.muted}>{due.value}</Row>}
        {decision && (
          <Row label={decision.label} muted={decision.muted}>
            {/* A signed line: the word, then who and when beside their avatar (D-206). */}
            {decision.signed ? (
              <span className="flex flex-col gap-1">
                <span className="font-semibold">{decision.signed.word}</span>
                <span className="flex min-w-0 items-start gap-1.5 text-meta text-muted-foreground">
                  <Avatar name={decision.signed.name} id={decision.signed.id} size="sm" decorative />
                  <span className="min-w-0 text-pretty">{decision.signed.line}</span>
                </span>
              </span>
            ) : (
              decision.value
            )}
          </Row>
        )}
        {owner && <Row label={owner.label} muted={owner.muted}>{owner.value}</Row>}
        {facts.map((f) => (
          <Row key={f.label} label={f.label}>
            {f.value}
            {f.sub && <span className="text-muted-foreground"> · {f.sub}</span>}
          </Row>
        ))}
        {spend.usd > 0 && (
          <Row label="AI spend">
            <TextLink href={`/rfps/${rfpId}/timeline?ai=1`} className="text-foreground">
              {usd(spend.usd)}
            </TextLink>
            <span className="text-muted-foreground"> · {count(spend.runs, "run")}</span>
          </Row>
        )}
      </dl>
      {analysis && <AnalysisLine analysis={analysis} suggested={suggested} gatesTile={gatesTile} rfpId={rfpId} />}
    </Card>
  );
}

function Row({ label, muted, children }: { label: string; muted?: boolean; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 break-words tabular-nums", muted && "text-muted-foreground")}>{children}</dd>
    </div>
  );
}

/**
 * D-251 Q1: the analysis is Decision's, so here it is one line with the way there: the system's
 * suggestion while undecided, the eligibility read, the risk level, "Open Decision". Nothing is shown
 * that Decision does not show in full. The tier is the header's and the gates count is the "Gates
 * decided" tile's, so neither is repeated here (rule 6); with no gates on record the package's
 * eligibility word stands in.
 */
function AnalysisLine({ analysis, suggested, gatesTile, rfpId }: { analysis: OverviewAnalysis; suggested: string | null; gatesTile: boolean; rfpId: string }) {
  const eligibility = gatesTile ? null : analysis.dimensions.find((d) => d.key === "eligibility")?.level;
  const risk = analysis.dimensions.find((d) => d.key === "risk")?.level;
  const decision = shownNow(`/rfps/${rfpId}/decision`);
  const items: React.ReactNode[] = [
    suggested && `Suggested: ${suggested}`,
    eligibility,
    risk && `Risk ${risk.toLowerCase()}`,
    analysis.stale && (analysis.made_at ? `Changed since the ${monthDay(analysis.made_at)} package` : "Changed since the package"),
    decision && (
      <TextLink key="open" href={decision} inline>
        Open Decision
      </TextLink>
    ),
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
