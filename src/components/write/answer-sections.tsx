import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { Info } from "lucide-react";
import { BAND_LEGEND, ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { countVerdicts, encodeFlag, plainDetail } from "@/components/tsi/governance-map";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { weakestCheck } from "@/lib/draft/confidence";
import type { AnswerDetail } from "@/lib/write/answers";
import { actorName } from "@/lib/shell/people";
import { Avatar } from "@/components/tsi/avatar";
import { CitationRef, EvButton } from "./answer-body";
import { byRank, stripMarkers } from "./citations";
import { AskAbout } from "./expert-thread";

const H = "text-table font-semibold";

/** "Approved version 2 over 1 blocked and 1 contradicted claim · Nikki Parker, Sep 21, 11:54 PM". */
export function DecisionBanner({ approval, version, flags, nextVersion }: { approval: NonNullable<AnswerDetail["approval"]>; version: number; flags: GovernanceFlag[]; nextVersion: number | null }) {
  const name = actorName(approval.actor_id);
  // An edit clears stored flags; the approval event still names what it overrode.
  const blocked = Math.max(flags.filter((f) => f.verdict === "blocked").length, approval.overridden_flags.length);
  const red = flags.filter((f) => f.verdict === "red").length;
  const over = [blocked && `${blocked} blocked`, red && `${red} contradicted`].filter(Boolean).join(" and ");
  const overWords = over ? ` over ${over} ${blocked + red === 1 ? "claim" : "claims"}` : "";
  return (
    <section aria-label="Decision" className="flex gap-3 rounded-md border border-border-strong bg-surface p-4">
      <Avatar name={name} size="lg" decorative />
      <div className="min-w-0 flex-1 text-table">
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
      <VerdictRollup blocked={blocked} contradicts={red} className="self-start" />
    </section>
  );
}

/** Governance's 1 to 5 triage score as the reviewer's next move (design audit RF-22). */
function riskWords(score: number): string {
  if (score >= 4.5) return "Read this one first";
  if (score >= 3.5) return "Read closely";
  if (score >= 2.5) return "Worth a careful read";
  return "Low risk";
}

const WORST: Record<string, number> = { blocked: 0, red: 1, amber: 2, green: 3 };

/** Blocked and red first, each with its detail. Unreviewed sources collapse to one row. */
export function Checks({ flags, riskScore, checking, checked = true, approved = false }: { flags: GovernanceFlag[]; riskScore: number | null; checking?: React.ReactNode; checked?: boolean; approved?: boolean }) {
  const counts = countVerdicts(flags);
  const trustAmber = flags.filter((f) => f.kind === "trust_status" && f.verdict !== "green");
  const rows = flags.filter((f) => f.verdict !== "green" && !(f.kind === "trust_status" && f.verdict !== "blocked")).sort((a, b) => WORST[a.verdict] - WORST[b.verdict]);
  // AI plan phase 1: say so when checks ran without Jev, instead of showing stand-in reads as calibrated ones.
  const standIn = flags.filter((f) => f.calibrated === false).length;
  const unread = flags.filter((f) => f.detail.startsWith("Not checked")).length;
  const reduced = [standIn && `${standIn} read by a stand-in model instead of Jev`, unread && `${unread} didn’t come back`].filter(Boolean);
  return (
    <section aria-labelledby="checks-h" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="checks-h" className={H}>
          Checks
        </h2>
        <VerdictRollup {...counts} />
        {riskScore !== null && <span className="text-meta text-tertiary">{riskWords(riskScore)}</span>}
        {checking}
      </div>
      {!checked && (
        // Design audit RF-01: an approved version never says it can't be approved.
        <p className="text-table text-muted-foreground">
          {approved
            ? "This version was approved before the checks read it. Run checks from More to read it now; the approval stands."
            : "The checks haven’t read this version yet. They start by themselves after every draft and edit, and approval waits until they have read every sentence, number, certification and promise."}
        </p>
      )}
      {reduced.length > 0 && (
        <p className="text-table text-muted-foreground">Some checks ran in reduced mode: {reduced.join(", and ")}. Treat those verdicts as a first look.</p>
      )}
      {flags.length === 0 ? (
        checked && <p className="text-table text-muted-foreground">Checks ran on this version and found nothing to flag.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface">
          {rows.map((f, i) => {
            const enc = encodeFlag(f);
            return (
              <li key={i} className="flex flex-col gap-1 px-3 py-2.5 text-table">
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
            <li className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-table">
              <GovernanceChip family="unverified" label={`${trustAmber.length} unreviewed ${trustAmber.length === 1 ? "source" : "sources"}`} icon="circle-dashed" />
              <span className="min-w-0 flex-1 text-pretty text-muted-foreground">
                Every cited library item is imported and not yet reviewed. The answer can ship; each source should get an owner review.
              </span>
            </li>
          )}
        </ul>
      )}
    </section>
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
  return (
    <section aria-labelledby="claims-h" className="flex flex-col gap-2">
      <h2 id="claims-h" className={H}>
        Claims <span className="font-normal text-tertiary tabular-nums">{item.claims.length}</span>
      </h2>
      {item.claims.length === 0 ? (
        <p className="text-table text-muted-foreground">No sentence here is long enough to carry a claim.</p>
      ) : (
        <ol className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface">
          {item.claims.map((claim, i) => {
            const flag = citationFlags.filter((f) => f.claim_text === claim.claim_text).sort((a, b) => WORST[a.verdict] - WORST[b.verdict])[0];
            const enc = flag && encodeFlag(flag);
            return (
              <li key={i} className="flex gap-3 px-3 py-2.5 text-table">
                <span className="w-4 shrink-0 text-right text-meta text-tertiary tabular-nums">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-pretty">{claim.claim_text}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5">
                    {enc && <GovernanceChip family={enc.family} label={enc.label} icon={enc.icon} />}
                    {byRank(claim.source_ids.map((id) => ({ content_item_id: id, rank: rank.get(id) ?? null }))).map((t) => (
                      <CitationRef key={t.content_item_id} target={t} responseItemId={item.response_item_id} />
                    ))}
                  </p>
                  {/* CS-18: what the sentence check found, in the open rather than a title. */}
                  {flag && flag.verdict !== "green" && <p className="mt-1 text-pretty text-muted-foreground">{plainDetail(flag.detail)}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function Confidence({ detail }: { detail: AnswerDetail }) {
  const item = detail.item!;
  const c = item.confidence;
  if (!c) return null;
  return (
    <section aria-labelledby="conf-h" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 id="conf-h" className={H}>
          Confidence
        </h2>
        <ConfidenceMeter value={weakestCheck(c, { claims: item.claims.length })} name="Weakest check" />
        <Tooltip>
          <TooltipTrigger aria-label={`How the bands read. ${BAND_LEGEND}`} className="grid size-6 place-items-center rounded-xs text-tertiary outline-none hover:text-foreground focus-visible:focus-ring">
            <Info aria-hidden className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>{BAND_LEGEND}</TooltipContent>
        </Tooltip>
      </div>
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
    </section>
  );
}

/** What the sources don't say: the drafter's own list, kept visible. */
export function Gaps({ inferences, questions }: { inferences: string[]; questions: string[] }) {
  if (inferences.length === 0 && questions.length === 0) return null;
  return (
    <section aria-labelledby="gaps-h" className="flex flex-col gap-2">
      <h2 id="gaps-h" className={H}>
        What the sources don&rsquo;t say
      </h2>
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
    </section>
  );
}
