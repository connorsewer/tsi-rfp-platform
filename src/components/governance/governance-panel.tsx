import Link from "next/link";
import { GovernanceChip, type Verdict } from "@/components/rfp/chips";
import { Panel } from "@/components/rfp/page-header";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { RunChecksButton } from "./run-checks-button";

/**
 * WO-governance item 7. What the four checks found on one answer, grouped by
 * check, worst first. Every flag keeps its own words: the chip says the verdict,
 * the claim says what was read, and the detail — on hover and on focus — says
 * what the registry, the D3 list or the sources actually say.
 */

const GROUPS: Array<{ kind: GovernanceFlag["kind"]; title: string; lede: string }> = [
  { kind: "number_check", title: "Numbers", lede: "Every number read against the canonical-facts registry." },
  { kind: "d3_certification", title: "Certifications", lede: "Claims Compliance has to clear before they go out." },
  { kind: "trust_status", title: "Sources", lede: "The trust status of each library item this answer cites." },
  { kind: "promise_expansion", title: "Promises", lede: "Commitments read back against the frozen sources." },
  { kind: "citation_check", title: "Citations", lede: "Each claim read back against the source it cites." },
];

const VERDICT_LABEL: Record<Verdict, string> = { green: "Green", amber: "Amber", red: "Red", blocked: "Blocked" };
const ORDER: Record<Verdict, number> = { blocked: 0, red: 1, amber: 2, green: 3 };

export function GovernancePanel({
  rfpId,
  responseItemId,
  flags,
  riskScore,
  runChecks,
}: {
  rfpId: string;
  responseItemId: string;
  flags: GovernanceFlag[];
  riskScore: number | null;
  runChecks: (rfp_id: string, response_item_id: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const counts = flags.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.verdict]: (acc[f.verdict] ?? 0) + 1 }), {});
  const groups = GROUPS.map((group) => ({
    ...group,
    flags: flags.filter((f) => f.kind === group.kind).sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict]),
  })).filter((group) => group.flags.length > 0);

  return (
    <Panel className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Governance</h2>
          <p className="mt-1 max-w-prose text-pretty text-sm text-muted-foreground">
            Amber means not in the registry yet: the list of facts someone must verify. Nothing here is rejected, and nothing is rewritten.
          </p>
        </div>
        {riskScore !== null && (
          <p className="text-sm text-muted-foreground">
            Risk <span className="font-semibold tabular-nums text-foreground">{riskScore.toFixed(1)}</span> of 5
          </p>
        )}
      </div>

      {flags.length === 0 ? (
        <p className="mt-4 max-w-prose text-pretty text-sm text-muted-foreground">
          No check has run on this answer yet. Run them to see which numbers resolve against the registry, which certification claims are blocked, and which commitments go further than the sources.
        </p>
      ) : (
        <>
          <ul className="mt-4 flex flex-wrap gap-2">
            {(["blocked", "red", "amber", "green"] as const)
              .filter((verdict) => counts[verdict])
              .map((verdict) => (
                <li key={verdict}>
                  <GovernanceChip verdict={verdict}>
                    {counts[verdict]} {VERDICT_LABEL[verdict].toLowerCase()}
                  </GovernanceChip>
                </li>
              ))}
          </ul>

          {groups.map((group) => (
            <section key={group.kind} className="mt-5 border-t border-border pt-4">
              <h3 className="text-sm font-semibold">{group.title}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">{group.lede}</p>
              <ul className="mt-2 flex flex-col gap-2">
                {group.flags.map((flag, i) => (
                  <li key={`${flag.kind}-${i}`} className="flex flex-wrap items-baseline gap-2">
                    <GovernanceChip verdict={flag.verdict} explain={flag.detail}>
                      {VERDICT_LABEL[flag.verdict]}
                    </GovernanceChip>
                    <span className="min-w-0 flex-1 text-pretty text-sm">
                      {flag.claim_text}
                      {/* A red or blocked detail is the point, so it is on the page and not only in the tooltip. */}
                      {(flag.verdict === "red" || flag.verdict === "blocked") && (
                        <span className="mt-0.5 block text-pretty text-sm text-muted-foreground">{flag.detail}</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <RunChecksButton rfpId={rfpId} responseItemId={responseItemId} run={runChecks} />
        <Link
          href={`/rfps/${rfpId}/drafting/registry`}
          className="rounded-sm text-sm font-semibold underline underline-offset-4 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
        >
          Facts registry
        </Link>
      </div>
    </Panel>
  );
}
