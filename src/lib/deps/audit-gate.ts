/**
 * G-06. What fails CI in `npm audit`: a high or critical advisory in a package the running app
 * ships (`--omit=dev`), unless it is listed below with why it can't reach the running app and the
 * day someone looks again. A listed advisory past its date fails too, so the list can't go stale.
 */

/** The parts of `npm audit --json` this reads. */
export interface AuditReport {
  vulnerabilities: Record<string, { name: string; severity: string; via: Array<string | { source?: number; url?: string; title?: string; severity?: string }> }>;
}

export interface Accepted {
  /** The advisory's GitHub id, as in its url. */
  ghsa: string;
  why: string;
  /** YYYY-MM-DD. After it, the advisory fails again until someone re-reads it. */
  until: string;
}

export const ACCEPTED: Accepted[] = [
  {
    ghsa: "GHSA-vfj7-8cjw-p6xm",
    why: "braces, through fast-glob in the shadcn CLI. The app imports only shadcn/tailwind.css at build time; the CLI never runs in the app. No fixed braces exists yet.",
    until: "2026-11-09",
  },
];

const BLOCKING = new Set(["high", "critical"]);
const ghsaOf = (url: string | undefined) => url?.match(/GHSA-[\w-]+/)?.[0] ?? null;

/** Each advisory that fails the gate, one line each; empty when the gate passes. */
export function auditProblems(report: AuditReport, today: string, accepted: Accepted[] = ACCEPTED): string[] {
  const out = new Set<string>();
  for (const v of Object.values(report.vulnerabilities)) {
    for (const via of v.via) {
      if (typeof via === "string" || !via.severity || !BLOCKING.has(via.severity)) continue;
      const ghsa = ghsaOf(via.url);
      const ok = accepted.find((a) => a.ghsa === ghsa);
      if (ok && ok.until >= today) continue;
      out.add(`${v.name}: ${via.title ?? "advisory"} (${via.severity}${ghsa ? `, ${ghsa}` : ""})${ok ? `, accepted until ${ok.until}: look again` : ""}`);
    }
  }
  return [...out].sort();
}
