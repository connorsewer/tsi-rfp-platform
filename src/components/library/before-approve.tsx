import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encodeFlag, flagLine, plainDetail } from "@/components/tsi/governance-map";
import type { BeforeApprove } from "@/lib/library/before-approve";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { cn } from "@/lib/utils";

const D3_CODE = /\s*\(D3, [^()]*(?:\([^()]*\)[^()]*)*\)/;

/** A flag's detail in plain words: no rule ids, a capital letter to start. */
export function flagWords(detail: string): string {
  const s = plainDetail(detail.replace(D3_CODE, "")).trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A flag beside its chip, in the reviewer packet's words: what the chip doesn't already say, no rule ids. */
export function flagSentence(flag: Pick<GovernanceFlag, "kind" | "verdict" | "detail">): string {
  const s = flagLine({ ...flag, detail: flag.detail.replace(D3_CODE, "") }).text.trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Blocked claims that share a rule read as one line: "“HITRUST”, “HITRUST CSF” may not be claimed. …" */
function blockedLines(flags: GovernanceFlag[]): string[] {
  const byRule = new Map<string, Set<string>>();
  for (const f of flags) {
    const rule = flagWords(f.detail).replace(/^"[^"]*"\s*/, "").replace(/^may not be asserted\.\s*/, "");
    const claims = byRule.get(rule) ?? new Set<string>();
    claims.add(f.claim_text.trim());
    byRule.set(rule, claims);
  }
  return [...byRule].map(([rule, claims]) => `${[...claims].map((c) => `\u201c${c}\u201d`).join(", ")} may not be claimed. ${rule}`.trim());
}

const NUMBERS: Record<BeforeApprove["numbers"], string | null> = {
  read: null,
  older_text: "The figures were read against the facts list before the text last changed; they have not been read since.",
  never: "The figures have not been read against the facts list yet.",
};

/**
 * The checks a draft gets, shown where a library entry is approved: the trust sheet,
 * Today's library form and the review page. Plain lines, the flag chips the rest of the app uses,
 * and nothing when there is nothing to say.
 */
export function BeforeApproveBlock({ checks, className, quiet = false }: { checks: BeforeApprove; className?: string; /** Render nothing when there is nothing to say (queues). */ quiet?: boolean }) {
  const numbers = NUMBERS[checks.numbers];
  const clean = !checks.flags.length && !checks.notes.length;
  if (quiet && clean && !numbers) return null;
  // Blocked claims and contradicted figures one per line; the certifications Compliance confirms on one.
  const blocked = checks.flags.filter((f) => f.verdict === "blocked");
  const figures = checks.flags.filter((f) => f.verdict === "red");
  const confirm = [...new Map(checks.flags.filter((f) => f.verdict === "amber").map((f) => [f.claim_text.toLowerCase(), f] as const)).values()];
  return (
    <section aria-label="Before you approve" className={cn("flex flex-col gap-1.5 text-table", className)}>
      <h3 className="text-meta font-semibold text-muted-foreground">Before you approve</h3>
      {clean && !numbers && <p>No blocked claims, and no figures the facts list disagrees with.</p>}
      {(blocked.length > 0 || figures.length > 0) && (
        <ul className="flex flex-col gap-1.5">
          {blockedLines(blocked).map((line) => (
            <li key={line} className="flex items-start gap-2">
              <GovernanceChip family="blocked" label="Blocked claim" icon="octagon-x" className="mt-px shrink-0" />
              <span className="min-w-0 text-pretty">{line}</span>
            </li>
          ))}
          {figures.map((f, i) => {
            const e = encodeFlag(f);
            return (
              <li key={i} className="flex items-start gap-2">
                <GovernanceChip family={e.family} label={e.label} icon={e.icon} className="mt-px shrink-0" />
                <span className="min-w-0 text-pretty">{flagSentence(f)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {confirm.length > 0 && (
        <p className="flex items-start gap-2">
          <GovernanceChip family="unverified" label="Compliance confirms" icon="circle-dashed" className="mt-px shrink-0" />
          <span className="min-w-0 text-pretty">{confirm.map((f) => `\u201c${f.claim_text}\u201d`).join(", ")}</span>
        </p>
      )}
      {checks.notes.length > 0 && (
        <ul className="flex list-disc flex-col gap-0.5 pl-4">
          {checks.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {numbers && (
        <p className="text-muted-foreground">
          {numbers} {clean ? "Certification wording was checked now and is clean." : "Certification wording was checked now."}
        </p>
      )}
      {checks.blocking && <p className="text-muted-foreground">You can approve it anyway. Say why in the note.</p>}
    </section>
  );
}
