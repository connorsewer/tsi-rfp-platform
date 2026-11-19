import Link from "@/components/ui/link";
import { label } from "@/components/rfp/labels";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { Tip } from "@/components/tsi/tip";

/**
 * The classifier's reading, as a suggestion: dashed and neutral, never a verdict hue
 * (intake.md "Classification"). Not yet read, or a read that could not run, is one word: "Not read".
 */
export function ClassificationChip({ classification, unavailable }: { classification: string; unavailable?: boolean }) {
  if (unavailable) return <span className="text-meta text-muted-foreground">Not read</span>;
  if (classification === "unclassified") return <span className="text-meta text-muted-foreground">Not read</span>;
  return (
    // The shared dashed tag beside the reading, not a chip of its own.
    <span className="inline-flex max-w-full items-center gap-1.5 text-meta whitespace-nowrap">
      <span className="truncate">{label(classification)}</span>
      <SuggestedTag />
    </span>
  );
}

/** Deterministic, so it says so: no model decided this. */
export function DuplicateFlag({ duplicateOf }: { duplicateOf: string | null }) {
  if (!duplicateOf) return null;
  return (
    <Tip text={"Matched on subject, issuer inside 30 days and file checksum. No model involved."}><Link href={`/intake/${duplicateOf}`} className="inline-flex rounded-xs outline-none focus-visible:focus-ring">
      <GovernanceChip family="unverified" label="Possible duplicate" icon="circle-dashed" />
    </Link></Tip>
  );
}
