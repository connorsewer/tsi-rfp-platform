"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Meter } from "@/components/tsi/meter";
import type { CoverageLevel } from "@/lib/library/coverage-words";
import type { RequirementView, RequirementsData } from "@/lib/extract/requirements-view";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToolbarAct } from "@/components/tsi/list-toolbar";

const LINK = cn(LINK_INLINE, "disabled:opacity-60");

/**
 * D-069. How many questions the library already answers with an approved entry, and
 * the rest as filters. Rule 16: it ends the count line rather than adding a band under it.
 */
export function LibraryCoverage({
  rfpId,
  coverage,
  read,
  onPick,
}: {
  rfpId: string;
  coverage: RequirementsData["coverage"];
  read?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  onPick: (level: CoverageLevel) => void;
}) {
  const { pending, run } = useCoverageRead(rfpId, read);

  if (coverage?.running) {
    return (
      <span role="status" className="text-activity">
        Reading the library against each question.
      </span>
    );
  }
  if (!coverage?.at) {
    return (
      <span>
        {read ? (
          <button type="button" disabled={pending} onClick={run} className={LINK}>
            Check library coverage
          </button>
        ) : (
          "Library coverage not checked yet."
        )}
      </span>
    );
  }
  const c = coverage.counts;
  // D-375: questions the read never saw (it ran before the list was read again) count in the total, and are said.
  const total = c.approved + c.unreviewed_only + c.partial + c.none + coverage.unchecked;
  const rest: Array<[CoverageLevel, string]> = (
    [
      ["unreviewed_only", `${c.unreviewed_only} only unreviewed`],
      ["partial", `${c.partial} partly`],
      ["none", `${c.none} with nothing`],
    ] as Array<[CoverageLevel, string]>
  ).filter(([l]) => c[l] > 0);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <Meter value={c.approved} max={total} label="Questions with an approved library answer" valueText={`${c.approved} of ${total} questions have an approved library answer`} />
      {rest.map(([level, words]) => (
        <button key={level} type="button" onClick={() => onPick(level)} className={LINK}>
          {words}
        </button>
      ))}
      {coverage.unchecked > 0 && <span>{coverage.unchecked} not checked yet</span>}
      {read && (
        // D-375: while questions wait unchecked, the check is the next step, so it reads as a link; otherwise it stays quiet.
        <button
          type="button"
          disabled={pending}
          onClick={run}
          className={coverage.unchecked > 0 ? LINK : "text-tertiary underline-offset-2 hover:text-foreground hover:underline outline-none focus-visible:focus-ring disabled:opacity-60"}
        >
          Check library coverage
        </button>
      )}
    </span>
  );
}

function useCoverageRead(rfpId: string, read?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const r = await read!(rfpId);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      router.refresh();
    });
  return { pending, run };
}

/** The coverage the count line reads, in words, for the info tip that stands in for it in a narrow pane. */
export function coverageWords(coverage: RequirementsData["coverage"]): string {
  if (coverage?.running) return "Reading the library against each question.";
  if (!coverage?.at) return "Library coverage not checked yet.";
  const c = coverage.counts;
  const total = c.approved + c.unreviewed_only + c.partial + c.none + coverage.unchecked;
  const rest = [c.unreviewed_only && `${c.unreviewed_only} only unreviewed`, c.partial && `${c.partial} partly`, c.none && `${c.none} with nothing`, coverage.unchecked && `${coverage.unchecked} not checked yet`].filter(Boolean);
  return `Library coverage: ${c.approved} of ${total} questions have an approved library answer${rest.length ? `; ${rest.join(", ")}` : ""}.`;
}

/**
 * Check library coverage as an item in the list toolbar's More, where the count line folds its coverage into a tip
 * (a narrow pane). Draws nothing in the row.
 */
export function CheckCoverageInMore({ rfpId, coverage, read }: { rfpId: string; coverage: RequirementsData["coverage"]; read?: (rfp_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const { pending, run } = useCoverageRead(rfpId, read);
  useToolbarAct(
    () => (
      <DropdownMenuItem disabled={pending} onClick={run}>
        Check library coverage
      </DropdownMenuItem>
    ),
    !!read && !coverage?.running,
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
