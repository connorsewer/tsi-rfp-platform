/**
 * `npx tsx scripts/mark-restricted.ts [--from records.jsonl] [--apply] [--actor connor.laughlin]`
 *
 * D-141 (CE-1). Marks library answers restricted: client references with named contacts, TSI's
 * tax, licence or registration numbers, references that name a competitor. Drafts can still
 * cite them; every draft that does says so for the reviewer.
 *
 * - Without `--from`, it finds them by rule in the library itself (an older client reference; a
 *   reference that carries an email or phone number; a tax, UEI, CAGE or licence number).
 * - With `--from`, it reads the cleaned export's records file (JSON lines) and takes every record
 *   whose `retrieval_tier` is `restricted`, matched to the library by its Responsive question id.
 *   The rule's finds are listed beside it, so the two can be compared.
 * - Without `--apply` it prints what it would mark (id, reasons, title) and writes nothing.
 *   With `--apply` it marks them, one `content.restricted_set` event each. An entry someone
 *   already marked, or lifted, is left as they set it.
 *
 * No model is called. Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 * On Railway: upload the records file to the volume first, then
 *   railway ssh -- npx tsx scripts/mark-restricted.ts --from /app/data/records.jsonl
 */
import { readFileSync } from "node:fs";
import { openAppDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { restrictedOf, restrictedReasonsIn, setRestricted, type RestrictedReason } from "@/lib/library/restricted";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const apply = process.argv.includes("--apply");
const actor = flag("actor") || "scripts.markRestricted";
const from = flag("from");

/** Fields a cleaned-export record may carry its Responsive question id in, most likely first. */
const ID_FIELDS = ["question_id", "responsive_question_id", "responsive_id", "origin_ref", "source_id", "record_id", "id", "content_item_id"];

/** A record's flags, in the cleaned export's words, to our reasons. */
function reasonsOf(record: Record<string, unknown>): RestrictedReason[] {
  const words = JSON.stringify([record.hold_reasons, record.sensitive, record.restricted_reasons, record.sensitivity_reasons]).toLowerCase();
  const out = new Set<RestrictedReason>();
  if (/competitor/.test(words)) out.add("competitor_reference");
  if (/tax_id|license|licence|federal_registration|insurance_policy|uei|cage/.test(words)) out.add("registration_ids");
  if (/reference|contact|email|phone/.test(words) || !out.size) out.add("client_contacts");
  return [...out];
}

function readRecords(file: string): Array<Record<string, unknown>> {
  const text = readFileSync(file, "utf8").trim();
  if (text.startsWith("[")) return JSON.parse(text) as Array<Record<string, unknown>>;
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const items = db
    .select({
      content_item_id: content_items.content_item_id,
      title: content_items.title,
      content_text_or_reference: content_items.content_text_or_reference,
      metadata: content_items.metadata,
      origin_ref: content_items.origin_ref,
      trust_status: content_items.trust_status,
    })
    .from(content_items)
    .all();
  const byRef = new Map<string, (typeof items)[number]>();
  for (const i of items) {
    byRef.set(i.content_item_id, i);
    if (i.origin_ref) byRef.set(i.origin_ref, i);
  }

  const byRule = new Map<string, RestrictedReason[]>();
  for (const i of items) {
    if (["archived", "superseded", "rejected"].includes(i.trust_status)) continue;
    const reasons = restrictedReasonsIn(i);
    if (reasons.length) byRule.set(i.content_item_id, reasons);
  }

  const plan = new Map<string, RestrictedReason[]>();
  if (from) {
    const records = readRecords(from).filter((r) => r.retrieval_tier === "restricted");
    let missing = 0;
    const field = ID_FIELDS.find((f) => records.some((r) => typeof r[f] === "string" && byRef.has(String(r[f]))));
    for (const r of records) {
      const item = field ? byRef.get(String(r[field])) : undefined;
      if (!item) {
        missing++;
        continue;
      }
      plan.set(item.content_item_id, reasonsOf(r));
    }
    console.log(`${records.length} restricted records in ${from}; matched ${plan.size} library answers${field ? ` by "${field}"` : ""}; ${missing} not in the library.`);
    if (!field && records.length) console.log(`No id field matched. Record fields: ${Object.keys(records[0]).join(", ")}`);
    const ruleOnly = [...byRule.keys()].filter((id) => !plan.has(id));
    const fileOnly = [...plan.keys()].filter((id) => !byRule.has(id));
    console.log(`The rule finds ${byRule.size}: ${byRule.size - ruleOnly.length} of the file's, and ${ruleOnly.length} the file doesn't list (not marked). The file lists ${fileOnly.length} the rule misses.`);
  } else {
    for (const [id, reasons] of byRule) plan.set(id, reasons);
    console.log(`The rule finds ${plan.size} library answers to restrict.`);
  }

  let already = 0;
  let lifted = 0;
  const todo: Array<{ id: string; title: string; reasons: RestrictedReason[] }> = [];
  for (const [id, reasons] of plan) {
    const item = byRef.get(id)!;
    if (restrictedOf(item.metadata)) {
      already++;
      continue;
    }
    if ((item.metadata as { restricted_lifted?: unknown }).restricted_lifted) {
      lifted++;
      continue;
    }
    todo.push({ id, title: item.title, reasons });
  }
  console.log(`${todo.length} to mark; ${already} already restricted; ${lifted} left alone because a person lifted the mark.`);
  const counts = new Map<string, number>();
  for (const t of todo) for (const r of t.reasons) counts.set(r, (counts.get(r) ?? 0) + 1);
  for (const [r, n] of counts) console.log(`  ${r}: ${n}`);
  for (const t of todo) console.log(`${t.id}  ${t.reasons.join(",").padEnd(34)}  ${t.title.replace(/\s+/g, " ").slice(0, 80)}`);

  if (!apply) {
    console.log("\nPreview only. Nothing was written. Run again with --apply to mark them.");
    return;
  }
  const at = new Date().toISOString();
  const correlation_id = `mark-restricted-${at}`;
  let marked = 0;
  for (const t of todo) {
    const r = setRestricted(db, { content_item_id: t.id, restricted: true, reasons: t.reasons, actor_id: actor, correlation_id, at });
    if (r.ok) marked++;
    else console.log(`${t.id}: ${r.message}`);
  }
  console.log(`\nMarked ${marked} library answers restricted.`);
}

main();
