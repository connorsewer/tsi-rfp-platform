/**
 * `npx tsx scripts/audit-gate.ts`
 *
 * G-06. CI's dependency check: `npm audit` over what the running app ships, failing on any high or
 * critical advisory not accepted in src/lib/deps/audit-gate.ts.
 */
import { execFileSync } from "node:child_process";
import { auditProblems, type AuditReport } from "@/lib/deps/audit-gate";

let raw: string;
try {
  raw = execFileSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
} catch (err) {
  // npm audit exits non-zero whenever it finds anything; the report is still on stdout.
  raw = (err as { stdout?: string }).stdout ?? "";
}
const problems = auditProblems(JSON.parse(raw) as AuditReport, new Date().toISOString().slice(0, 10));
for (const p of problems) console.log(`::error title=npm audit::${p}`);
console.log(problems.length ? `${problems.length} blocking advisories.` : "No blocking advisories in what the app ships.");
process.exit(problems.length ? 1 : 0);
