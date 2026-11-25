/**
 * `npx tsx scripts/fix-library-facts.ts [--apply] [--out report.md] [--actor "Connor Laughlin"]`
 *
 * TSI holds neither ISO 27001 nor HITRUST, and SOC 2 is a report. Rewrites
 * the library answers that say otherwise (src/lib/library/fact-fix.ts). Without `--apply` it only
 * prints every change, before and after, and writes nothing. With `--apply` each change is the
 * answer's next version (editContentItem), so it is on the answer's history and can be undone;
 * an approved answer goes back to review like any other edit. No model is called.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import fs from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { RETIRED_TRUST } from "@/lib/library/cleanup";
import { editContentItem } from "@/lib/library/edit";
import { fixFacts } from "@/lib/library/fact-fix";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { certificationsText } from "@/lib/governance/certifications-fact";
import { APPROVED_TRUST } from "@/lib/retrieve/trust";
import { REGISTRY_SUBJECT } from "@/lib/facts/resolve";
import { FACTS_CHECK_RULES, keptFlags, textHash, type FactsCheckMark } from "@/lib/library/facts-check";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const apply = process.argv.includes("--apply");
const actor = flag("actor") || "Connor Laughlin";
const NOTE = "Fact fix approved by Connor (2026-09-24): TSI holds neither ISO 27001 nor HITRUST; SOC 2 is a Type II report.";
const APPROVED = new Set<string>(APPROVED_TRUST);

function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const retired = new Set<string>(RETIRED_TRUST);
  const rows = db
    .select()
    .from(content_items)
    .where(inArray(content_items.content_type, ["atomic_answer", "past_response_example"]))
    .all()
    .filter((r) => !retired.has(r.trust_status))
    .sort((a, b) => (b.usage_count ?? 0) - (a.usage_count ?? 0));

  const planned = rows.map((r) => ({ row: r, fix: fixFacts(r.content_text_or_reference) })).filter((p) => p.fix.changes.length || p.fix.kept.length);
  const changing = planned.filter((p) => p.fix.changes.length);
  const approved = changing.filter((p) => APPROVED.has(p.row.trust_status)).length;

  const out: string[] = [`# Library fact fix ${apply ? "(applied)" : "(preview: nothing written)"}`, ""];
  out.push(`${changing.length} answers change. ${approved} of them are approved and go back to review after the edit.`, "");
  for (const { row, fix } of changing) {
    out.push(`## ${row.title}`, `${row.content_item_id} · ${row.trust_status} · used ${row.usage_count ?? 0}x`, "");
    for (const c of fix.changes) out.push(`- **Before:** ${c.before}`, `  **After:** ${c.after || "(sentence removed)"}`);
    for (const k of fix.kept) out.push(`- **Left as is (about vendors or subcontractors):** ${k}`);
    out.push("");
  }
  const onlyKept = planned.filter((p) => !p.fix.changes.length);
  if (onlyKept.length) {
    out.push("## Left as is: about what vendors or subcontractors hold", "");
    for (const { row, fix } of onlyKept) for (const k of fix.kept) out.push(`- ${row.title}: ${k}`);
    out.push("");
  }

  let applied = 0;
  const failed: string[] = [];
  if (apply) {
    const row = certificationsText(db, REGISTRY_SUBJECT);
    for (const { row: item, fix } of changing) {
      const res = editContentItem(db, { content_item_id: item.content_item_id, body: fix.body, actor_id: actor, note: NOTE, base_version: item.version });
      if (!res.ok) {
        failed.push(`${item.title}: ${res.message}`);
        continue;
      }
      applied++;
      // The stored facts check read the old words: read the certifications again, keep figures still in the text.
      const meta = res.item.metadata as Record<string, unknown>;
      const prev = meta.facts_check as FactsCheckMark | undefined;
      if (prev) {
        const body = res.item.content_text_or_reference;
        const figures = prev.flags.filter((f) => f.kind === "number_check" && body.includes(/^"([^"]+)"/.exec(f.detail)?.[1] ?? "\u0000"));
        const mark: FactsCheckMark = { ...prev, text_hash: textHash(body), at: new Date().toISOString(), flags: keptFlags([...certificationCheck(body, row), ...figures]), rules: FACTS_CHECK_RULES };
        db.update(content_items).set({ metadata: { ...meta, facts_check: mark } }).where(eq(content_items.content_item_id, item.content_item_id)).run();
        // The links follow the facts read.
        refreshAnswerLinks(db, [item.content_item_id]);
      }
    }
    out.push(`Applied ${applied} of ${changing.length}.${failed.length ? ` Not applied:\n${failed.map((f) => `- ${f}`).join("\n")}` : ""}`);
  }

  const report = out.join("\n");
  const file = flag("out");
  if (file) {
    fs.writeFileSync(file, report);
    console.log(`Wrote ${file}.`);
  } else console.log(report);
  console.log(`\n${changing.length} answers ${apply ? `changed (${applied} applied)` : "would change"}; ${approved} approved ones go back to review. ${apply ? "" : "Run again with --apply to write them."}`);
}

main();
