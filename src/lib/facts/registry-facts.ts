import type { Proof, ProofKind } from "@/lib/governance/registry";
import type { StewardState, Stewardship } from "@/lib/facts/stewardship";

type RegistryRowLike = { proof: Proof; superseded_by?: unknown; steward: Stewardship; no_source?: boolean };

/**
 * The count line: "23 facts · 21 verified · 2 need verification". "No owner" is left out while it is true of
 * every fact (rule 7: a norm carries no information). The Library page puts this in its title row; the view
 * draws it above its toolbar unless `summary="none"`. Inside an RFP showing only the facts it uses, the line counts those
 * rows and says so (`scope`, X-9): "1 fact used in this RFP · 1 verified", never the whole registry over one row.
 */
export function registryFacts(rows: RegistryRowLike[], scope?: string): string {
  const count = (k: ProofKind) => rows.filter((r) => r.proof.kind === k).length;
  const live = rows.filter((r) => !r.superseded_by);
  const checkCount = (k: StewardState) => live.filter((r) => r.steward.state === k).length;
  const unowned = checkCount("unowned");
  const noSource = rows.filter((r) => r.no_source).length;
  return [
    `${rows.length} ${rows.length === 1 ? "fact" : "facts"}${scope ? ` ${scope}` : ""}`,
    `${count("verified")} verified`,
    count("needs_verification") && `${count("needs_verification")} need verification`,
    count("pending") && `${count("pending")} pending sign-off`,
    count("external_safe") && `${count("external_safe")} external-safe`,
    noSource && `${noSource} ${noSource === 1 ? "needs" : "need"} a source`,
    checkCount("due") && `${checkCount("due")} due for a check`,
    unowned > 0 && unowned < live.length && `${unowned} with no expert`,
  ]
    .filter(Boolean)
    .join(" · ");
}

