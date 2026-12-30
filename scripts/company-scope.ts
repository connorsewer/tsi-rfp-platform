/**
 * `npx tsx scripts/company-scope.ts [--estimate] [--max-reads 1500] [--concurrency 6] [--rfp <words in its name or buyer>]`
 *
 * D-202. Reads each shared (Other) library entry once for whether it holds for every TSI company,
 * so a DebtNext or VetVantage bid may draft from it. Entries whose words name TSI are settled with
 * no model; Jev reads the rest. A read is kept per entry at its words' hash, so a rerun reads only
 * new and changed entries. Until an entry is read, it stays out of DebtNext and VetVantage bids.
 *
 * `--estimate` saves nothing and asks Jev nothing: it says how many Jev reads a run would make and
 * about what they cost. `--rfp` also prints the matching RFPs' entity, line and library scope.
 * Nothing here changes a library entry or an RFP.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import { judge } from "@/lib/ai-gateway/judge";
import { openAppDb } from "@/lib/domain/db";
import { readCompanyScope } from "@/lib/library/company-scope";
import { libraryScope, libraryScopeLine } from "@/lib/draft/library-scope";
import { rfp_opportunities } from "@/lib/domain/schema";
import { like, or } from "drizzle-orm";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const num = (name: string) => (flag(name) !== null ? Number(flag(name)) : undefined);

async function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const estimate = process.argv.includes("--estimate");
  const named = flag("rfp");
  if (named) {
    const rows = db.select().from(rfp_opportunities).where(or(like(rfp_opportunities.rfp_name, `%${named}%`), like(rfp_opportunities.issuer_name, `%${named}%`))).all();
    for (const r of rows) {
      const s = libraryScope(r);
      console.log(`${r.rfp_name} (${r.issuer_name}): entity ${r.entity ?? "not set"}, line ${r.line_of_business}; bids as ${s.bidder}; reads ${s.lob.join(", ")}${s.sharedIfNeutral ? " (Other only once read as neutral)" : ""}; leaves out ${s.excludeLob.join(", ") || "nothing"}. ${libraryScopeLine(db, r.rfp_id) ?? ""}`);
    }
    if (!rows.length) console.log(`No RFP's name or buyer holds "${named}".`);
  }
  const r = await readCompanyScope(db, estimate ? null : (state, questions, opts, d) => judge(state, questions, opts, d), {
    maxReads: num("max-reads") ?? 1_500,
    concurrency: num("concurrency") ?? 6,
    onProgress: (m) => console.log(m),
  });
  console.log(`${r.shared} shared entries. ${r.current} already read at their current words. ${r.names_tsi} name TSI, so they stay out of DebtNext and VetVantage bids (no model read).`);
  if (estimate) console.log(`A run would ask Jev about ${r.jev_reads}: about ${r.est_tokens.toLocaleString()} input tokens, about $${r.est_usd.toFixed(2)} at the list price.`);
  else console.log(`Jev read ${r.jev_reads}: ${r.neutral} hold for every TSI company, ${r.failed} not read.${r.stopped ? " Stopped at --max-reads; run again for the rest." : ""}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
