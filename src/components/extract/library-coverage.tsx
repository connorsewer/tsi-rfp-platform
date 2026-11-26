"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import type { CoverageLevel } from "@/lib/library/coverage-words";
import type { RequirementView, RequirementsData } from "@/lib/extract/requirements-view";
import { TextLink } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToolbarAct } from "@/components/tsi/list-toolbar";

function useCoverageRead(rfpId: string, read?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const r = await read!(rfpId);
      if (r.ok) return void toast(r.message);
      toast.error(r.message);
      router.refresh();
    });
  return { pending, run };
}

/** D-376: Check library coverage, an item in the list toolbar's More at every width. Draws nothing in the row. */
export function CheckCoverageInMore({ rfpId, coverage, read }: { rfpId: string; coverage: RequirementsData["coverage"]; read?: (rfp_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const { pending, run } = useCoverageRead(rfpId, read);
  // D-376: in More at every width; the questions the last check did not see show as a count on More's button.
  const unchecked = coverage?.at ? coverage.unchecked : 0;
  useToolbarAct(
    () => (
      <DropdownMenuItem disabled={pending} onClick={run}>
        Check library coverage
        {unchecked > 0 && <span className="ml-auto pl-3 text-meta text-muted-foreground tabular-nums">{unchecked.toLocaleString()} not checked</span>}
      </DropdownMenuItem>
    ),
    { shown: !!read && !coverage?.running, flag: unchecked > 0 ? { n: unchecked, words: "not checked" } : undefined, always: true },
  );
  return null;
}

const MARK: Partial<Record<CoverageLevel, string>> = {
  unreviewed_only: "Unreviewed answer",
  partial: "Partly in the library",
  none: "Not in the library",
};

/** Only rows that differ from "an approved answer" carry a mark. */
export function LibraryMark({ library, className }: { library: RequirementView["library"]; className?: string }) {
  const words = library ? MARK[library.level] : undefined;
  return words ? <span className={cn("shrink-0 text-meta text-tertiary", className)}>{words}</span> : null;
}

const LEAD: Record<CoverageLevel, string> = {
  approved: "An approved answer covers it:",
  unreviewed_only: "An answer nobody has approved yet covers it:",
  partial: "The closest answer needs substantial rewriting:",
  none: "Nothing in the library answers this yet.",
};

export function LibraryDetail({ library }: { library: NonNullable<RequirementView["library"]> }) {
  const b = library.best;
  const chip = b ? encode("trust", b.trust_status) : null;
  return (
    <div>
      <h3 className="mb-1 text-meta font-semibold text-muted-foreground">In the library</h3>
      <p className="max-w-measure text-table text-pretty">
        {LEAD[library.level]}
        {b && library.level !== "none" && (
          <>
            {" "}
            <TextLink inline href={`/content/${b.id}`}>
              {b.title}
            </TextLink>{" "}
            {chip && <GovernanceChip family={chip.family} label={chip.label} icon={chip.icon} />}
          </>
        )}
      </p>
    </div>
  );
}
