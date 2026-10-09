import Link from "next/link";
import { label } from "@/components/rfp/labels";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { Tip } from "@/components/tsi/tip";

const SUGGESTED = "inline-flex h-5 max-w-full items-center gap-1 rounded-xs border border-dashed border-border-strong bg-surface px-1.5 text-meta whitespace-nowrap";

/**
 * The classifier's reading, as a suggestion: dashed and neutral, never a verdict hue
 * (intake.md "Classification"). Not yet read, or a read that could not run, is one word: "Not read" (design audit S2-10).
 */
export function ClassificationChip({ classification, unavailable }: { classification: string; unavailable?: boolean }) {
  if (unavailable) return <span className="text-meta text-muted-foreground">Not read</span>;
  if (classification === "unclassified") return <span className="text-meta text-muted-foreground">Not read</span>;
  return (
    <span className={SUGGESTED}>
      <span className="truncate">{label(classification)}</span>
      <span className="text-tertiary">suggested</span>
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
