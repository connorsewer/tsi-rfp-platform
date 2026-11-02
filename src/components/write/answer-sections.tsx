import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { Info } from "lucide-react";
import { BAND_LEGEND, ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { countVerdicts, encodeFlag, plainDetail, type VerdictCounts } from "@/components/tsi/governance-map";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { weakestCheck } from "@/lib/draft/confidence";
import type { AnswerDetail } from "@/lib/write/answers";
import { actorName } from "@/lib/shell/people";
import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";
import { CitationRef, EvButton } from "./answer-body";
import { byRank, stripMarkers } from "./citations";
import { AskAbout } from "./expert-thread";

/** "Approved version 2 over 1 blocked and 1 contradicted claim · Nikki Parker, Sep 21, 11:54 PM". */
export function DecisionBanner({ approval, version, flags, nextVersion }: { approval: NonNullable<AnswerDetail["approval"]>; version: number; flags: GovernanceFlag[]; nextVersion: number | null }) {
  const name = actorName(approval.actor_id);
  // An edit clears stored flags; the approval event still names what it overrode.
  const blocked = Math.max(flags.filter((f) => f.verdict === "blocked").length, approval.overridden_flags.length);
  const red = flags.filter((f) => f.verdict === "red").length;
  const over = [blocked && `${blocked} blocked`, red && `${red} contradicted`].filter(Boolean).join(" and ");
  const overWords = over ? ` over ${over} ${blocked + red === 1 ? "claim" : "claims"}` : "";
  return (
    // A card with no band, its edge a step stronger: the decision is the pane's record.
    <Card attrs={{ "aria-label": "Decision" }} className="border-border-strong" bodyClassName="@container p-4">
      {/* The sentence names what was overridden, so no count chips repeat it. */}
      <div className="grid grid-cols-[auto_1fr] gap-3">
        <Avatar name={name} size="lg" decorative />
        <div className="min-w-0 text-table">
          <p>
            <b className="font-semibold">
              Approved version {version}
              {overWords}
            </b>{" "}
            <span className="text-muted-foreground">
              · {name}, {formatDateTime(approval.at)}
            </span>
          </p>
          {approval.override_reason && <p className="mt-1 text-muted-foreground">Reason: &ldquo;{approval.override_reason}&rdquo;</p>}
          {/* Null where no one can edit (a viewer, a closed RFP): the line is about an act. */}
          {nextVersion !== null && <p className="mt-1 text-muted-foreground">Editing writes version {nextVersion} and clears this approval.</p>}
        </div>
      </div>
    </Card>
  );
}

/** The next move on this answer: the worst flag by name, else governance's 1 to 5 triage score as what to do. */
function nextMove(counts: VerdictCounts, score: number | null): string | null {
  const blocked = counts.blocked ?? 0;
  const red = counts.contradicts ?? 0;
  if (blocked) return blocked === 1 ? "Fix the blocked claim first" : `Fix the ${blocked} blocked claims first`;
  if (red) return red === 1 ? "Check the contradicted claim first" : `Check the ${red} contradicted claims first`;
  if (score === null) return null;
  if (score >= 4.5) return "Read this answer before the others";
  if (score >= 2.5) return "Read every sentence against its source";
  return "Low risk";
}

const WORST: Record<string, number> = { blocked: 0, red: 1, amber: 2, green: 3 };

/** Blocked and red first, each with its detail. Unreviewed sources collapse to one row. */
export function Checks({ flags, riskScore, checking, checked = true, approved = false }: { flags: GovernanceFlag[]; riskScore: number | null; checking?: React.ReactNode; checked?: boolean; approved?: boolean }) {
  const counts = countVerdicts(flags);
  const move = nextMove(counts, riskScore);
  const trustAmber = flags.filter((f) => f.kind === "trust_status" && f.verdict !== "green");
  const rows = flags.filter((f) => f.verdict !== "green" && !(f.kind === "trust_status" && f.verdict !== "blocked")).sort((a, b) => WORST[a.verdict] - WORST[b.verdict]);
  // Say so when checks ran without Jev, instead of showing stand-in reads as calibrated ones.
  const standIn = flags.filter((f) => f.calibrated === false).length;
  const unread = flags.filter((f) => f.detail.startsWith("Not checked")).length;
  const reduced = [standIn && `${standIn} read by a stand-in model instead of the fact checker`, unread && `${unread} did not come back`].filter(Boolean);
  return (
    <Card
      id="checks-h"
      title="Checks"
      meta={flags.length === 0 && checked ? "Nothing to flag" : undefined}
      lead={
        <>
          {/* Each row below names its verdict, so the header names only the next move. */}
          {move && <span className="text-meta font-normal text-tertiary">{move}</span>}
          {checking}
        </>
      }
    >
      {(!checked || reduced.length > 0) && (
        <div className="flex flex-col gap-2 p-4">
          {!checked && (
            // An approved version never says it can't be approved.
            <p className="text-table text-muted-foreground">
              {approved
                ? "This version was approved before the checks read it. Run checks from More to read it now; the approval stands."
                : "The checks have not read this version yet. They start by themselves after every draft and edit, and approval waits until they have read every sentence, number, certification and promise."}
            </p>
          )}
          {reduced.length > 0 && (
            <p className="text-table text-muted-foreground">Some checks ran in reduced mode: {reduced.join(", and ")}. Treat those verdicts as a first look.</p>
          )}
        </div>
      )}
      {flags.length > 0 && (
        <ul className={cn("flex flex-col divide-y divide-divider", (!checked || reduced.length > 0) && "border-t border-divider")}>
          {rows.map((f, i) => {
            const enc = encodeFlag(f);
            return (
              <li key={i} className="flex flex-col gap-1 px-4 py-2.5 text-table">
                <span className="flex flex-wrap items-center gap-2">
                  <GovernanceChip family={enc.family} label={enc.label} icon={enc.icon} />
                  <span className="text-meta text-tertiary">{label(f.kind)}</span>
                  {f.fact_id && (
                    <EvButton ev={`fact:${f.fact_id}`} className="text-meta">
                      Registry fact
                    </EvButton>
                  )}
                </span>
                <span className="text-pretty">&ldquo;{stripMarkers(f.claim_text)}&rdquo;</span>
                <span className="text-pretty text-muted-foreground">{plainDetail(f.detail)}</span>
              </li>
            );
          })}
          {trustAmber.length > 0 && (
            <li className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-table">
              <GovernanceChip family="unverified" label={`${trustAmber.length} unreviewed ${trustAmber.length === 1 ? "source" : "sources"}`} icon="circle-dashed" />
              <span className="min-w-0 flex-1 text-pretty text-muted-foreground">
                Every cited library item is imported and not yet reviewed. The answer can go to the buyer. Each source still needs a review by its owner.
              </span>
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}

/** Each claim, how it is supported, and the sources it cites as pills. */
export function Claims({ detail, checked = true }: { detail: AnswerDetail; checked?: boolean }) {
  const item = detail.item!;
  const rank = new Map((detail.sourceSet ?? []).map((s) => [s.content_item_id, s.rank] as const));
  const citationFlags = item.flags.filter((f) => f.kind === "citation_check");
  // Nothing read yet and nothing to show: the checks list each sentence once they run.
  if (!checked && item.claims.length === 0) {
    return <p className="text-table text-muted-foreground">Each sentence of this version is read against its sources once the checks run.</p>;
  }
  // No sentence long enough to carry a claim: Confidence already says "No claims to check".
  if (item.claims.length === 0) return null;
  return (
    <Card id="claims-h" title="Claims" meta={item.claims.length}>
      <ol className="flex flex-col divide-y divide-divider">
        {item.claims.map((claim, i) => {
          const flag = citationFlags.filter((f) => f.claim_text === claim.claim_text).sort((a, b) => WORST[a.verdict] - WORST[b.verdict])[0];
          const enc = flag && encodeFlag(flag);
          return (
            <li key={i} className="flex gap-3 px-4 py-2.5 text-table">
              <span className="w-4 shrink-0 text-right text-meta text-tertiary tabular-nums">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="text-pretty">{claim.claim_text}</p>
                <p className="mt-1 flex flex-wrap items-center gap-1.5">
                  {enc && <GovernanceChip family={enc.family} label={enc.label} icon={enc.icon} />}
                  {byRank(claim.source_ids.map((id) => ({ content_item_id: id, rank: rank.get(id) ?? null }))).map((t) => (
                    <CitationRef key={t.content_item_id} target={t} responseItemId={item.response_item_id} />
                  ))}
                </p>
                {/* What the sentence check found, in the open rather than a title. */}
                {flag && flag.verdict !== "green" && <p className="mt-1 text-pretty text-muted-foreground">{plainDetail(flag.detail)}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

export function Confidence({ detail }: { detail: AnswerDetail }) {
  const item = detail.item!;
  const c = item.confidence;
  if (!c) return null;
  return (
    <Card
      id="conf-h"
      title="Confidence"
      bodyClassName="flex flex-col gap-2 p-4"
      lead={
        <span className="flex items-center gap-2 font-normal">
        <ConfidenceMeter value={weakestCheck(c, { claims: item.claims.length })} name="Weakest check" />
        <Tooltip>
          <TooltipTrigger aria-label={`How the bands read. ${BAND_LEGEND}`} className="grid size-6 place-items-center rounded-xs text-tertiary outline-none hover:text-foreground focus-visible:focus-ring">
            <Info aria-hidden className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>{BAND_LEGEND}</TooltipContent>
        </Tooltip>
        </span>
      }
    >
      <dl className="grid gap-x-6 gap-y-2 text-table @xl:grid-cols-3">
        {(
          [
            ["Source support", item.claims.length === 0 ? null : c.source_support],
            ["Requirement coverage", c.requirement_coverage],
            ["Freshness", c.freshness],
          ] as const
        ).map(([name, value]) => (
          <div key={name} className="flex flex-col gap-1">
            <dt className="text-meta text-muted-foreground">{name}</dt>
            <dd>{value === null ? <span className="text-meta text-muted-foreground">No claims to check</span> : <ConfidenceMeter value={value} name={name} />}</dd>
          </div>
        ))}
      </dl>
      <p className="text-table text-muted-foreground">
        {detail.routing && detail.routing.required_reviews.length > 0
          ? `Needs ${detail.routing.required_reviews.map((r) => label(r).toLowerCase()).join(", ")}: ${detail.routing.reasons.map((r) => r.because).join(" ")}`
          : "No threshold was missed. A person still reads it before it is approved."}
      </p>
    </Card>
  );
}

/** What the sources don't say: the drafter's own list, kept visible. */
export function Gaps({ inferences, questions }: { inferences: string[]; questions: string[] }) {
  if (inferences.length === 0 && questions.length === 0) return null;
  return (
    <Card id="gaps-h" title={<>What the sources do not say</>} bodyClassName="p-4">
      <ul className="flex flex-col gap-1.5 text-table">
        {inferences.map((t, i) => (
          <li key={`i${i}`} className="flex gap-2">
            <GovernanceChip family="unverified" label="Unsupported" />
            <span className="text-pretty">{t}</span>
            <AskAbout question={`Can you confirm this, or say what we should write instead? "${t}"`} />
          </li>
        ))}
        {questions.map((t, i) => (
          <li key={`q${i}`} className="flex gap-2">
            <GovernanceChip family="neutral" label="Open question" icon="circle-minus" />
            <span className="text-pretty">{t}</span>
            <AskAbout question={t} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
