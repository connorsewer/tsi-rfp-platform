/**
 * `npx tsx scripts/reread-company-facts.ts [--apply] [--actor "Connor Laughlin"]`
 *
 * D-547, once after migration 0113 is live. Library answers tagged for TSI Canada, DebtNext or VetVantage
 * were last read against TSI's value. Each one that states a fact is read again against its company's value
 * now: the company's own value where it keeps one (0113 moved those from the line), or TSI's value marked as
 * borrowed (amber, never red). Model-free: the same re-read a company value change runs (`fanOutCompanyValue`).
 *
 * Without `--apply` it does every re-read inside one transaction, prints what would change, and rolls it all
 * back, so nothing is written. With `--apply` it keeps them. Run the dry run first.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { openAppDb } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { companyName, effectiveFacts, FACT_COMPANIES } from "@/lib/facts/resolve";
import { fanOutCompanyValue, type FanOutReport } from "@/lib/library/fact-links";

const apply = process.argv.includes("--apply");
const i = process.argv.indexOf("--actor");
const actor = (i === -1 ? null : process.argv[i + 1]) || "Connor Laughlin";

class DryRun extends Error {}

function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const facts = effectiveFacts(db.select().from(facts_registry).all());
  const reports: Array<{ company: string; report: FanOutReport }> = [];
  try {
    db.transaction(() => {
      for (const c of facts)
        for (const company of FACT_COMPANIES) {
          const report = fanOutCompanyValue(db, { fact_id: c.fact.fact_id, company, from: c.fact.value_text, actor_id: actor, correlation_id: "d547-reread-company-facts" });
          if (report?.answers) reports.push({ company: companyName(company), report });
        }
      if (!apply) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  const out = [`# Company facts re-read ${apply ? "(applied)" : "(dry run: nothing written)"}`, ""];
  const total = reports.reduce((n, r) => n + r.report.answers, 0);
  out.push(`${total} library answers ${apply ? "were" : "would be"} read again, across ${reports.length} fact and company pairs.`, "");
  for (const { company, report } of reports) out.push(`- ${report.label}, ${company} (now ${report.to}): ${report.answers} read again, ${report.now_agree} agree, ${report.now_disagree} disagree`);
  console.log(out.join("\n"));
}

main();
