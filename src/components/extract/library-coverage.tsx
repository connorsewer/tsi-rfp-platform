"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Meter } from "@/components/tsi/meter";
import type { CoverageLevel } from "@/lib/library/coverage-words";
import type { RequirementView, RequirementsData } from "@/lib/extract/requirements-view";

const LINK = "text-link underline decoration-link/40 underline-offset-2 hover:decoration-link outline-none focus-visible:focus-ring disabled:opacity-60";

/**
 * D-069 (audit A-06). One line under the requirement counts: how many questions the library
 * already answers with an approved entry, and the rest as filters.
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
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const r = await read!(rfpId);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      router.refresh();
    });

  if (coverage?.running) {
    return (
      <p role="status" className="mt-1 text-meta text-activity">
        Reading the library against each question.
      </p>
    );
  }
  if (!coverage?.at) {
    return (
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
        <span>Library coverage for these questions hasn&apos;t been checked yet.</span>
        {read && (
          <button type="button" disabled={pending} onClick={run} className={LINK}>
            Check library coverage
          </button>
        )}
      </p>
    );
  }
  const c = coverage.counts;
  const total = c.approved + c.unreviewed_only + c.partial + c.none;
  const rest: Array<[CoverageLevel, string]> = (
    [
      ["unreviewed_only", `${c.unreviewed_only} only unreviewed`],
      ["partial", `${c.partial} partly`],
      ["none", `${c.none} with nothing`],
    ] as Array<[CoverageLevel, string]>
  ).filter(([l]) => c[l] > 0);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
      <Meter value={c.approved} max={total} label="Questions with an approved library answer" valueText={`${c.approved} of ${total} questions have an approved library answer`} />
      {rest.map(([level, words]) => (
        <button key={level} type="button" onClick={() => onPick(level)} className={LINK}>
          {words}
        </button>
      ))}
      {read && (
        <button type="button" disabled={pending} onClick={run} className="text-tertiary underline-offset-2 hover:text-foreground hover:underline outline-none focus-visible:focus-ring disabled:opacity-60">
          Check library coverage
        </button>
      )}
    </div>
  );
}

const MARK: Partial<Record<CoverageLevel, string>> = {
  unreviewed_only: "Unreviewed answer",
  partial: "Partly in the library",
  none: "Not in the library",
};

/** Only rows that differ from "an approved answer" carry a mark. */
export function LibraryMark({ library }: { library: RequirementView["library"] }) {
  const words = library ? MARK[library.level] : undefined;
  return words ? <span className="shrink-0 text-meta text-tertiary">{words}</span> : null;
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
            <Link href={`/content/${b.id}`} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {b.title}
            </Link>{" "}
            {chip && <GovernanceChip family={chip.family} label={chip.label} icon={chip.icon} />}
          </>
        )}
      </p>
    </div>
  );
}
