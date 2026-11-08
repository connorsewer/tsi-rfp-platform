/**
 * `npx tsx scripts/count-agent-person-acts.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/count-agent-person-acts.ts`)
 *
 * D-440. Before the four person-only agent ops go, counts what an outside agent (an `agent.` actor) did with
 * them on this database: answers it edited or wrote (`response_item.edited`, `response_item.written`), expert
 * replies it recorded (`sme_question.answered`) and fields it confirmed (`extraction.field_confirmed`, and
 * `extracted_fields.confirmed_by`). Practice RFPs count too. Opens the database DATABASE_PATH names read-only,
 * so it runs no migration and writes nothing. Prints one line per kind, then every event type an agent wrote.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";

const PERSON_ONLY = ["response_item.edited", "response_item.written", "sme_question.answered", "extraction.field_confirmed"] as const;

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const AGENT = "actor_id LIKE 'agent.%'";

const total = (db.prepare(`SELECT count(*) AS n FROM workflow_events`).get() as { n: number }).n;
const byType = db.prepare(`SELECT event_type, count(*) AS n FROM workflow_events WHERE ${AGENT} GROUP BY event_type ORDER BY n DESC, event_type`).all() as { event_type: string; n: number }[];
const count = new Map(byType.map((r) => [r.event_type, r.n]));
const fields = (db.prepare(`SELECT count(*) AS n FROM extracted_fields WHERE confirmed_by LIKE 'agent.%'`).get() as { n: number }).n;
const examples = db
  .prepare(`SELECT event_type, actor_id, rfp_id, related_object_id, event_at FROM workflow_events WHERE ${AGENT} AND event_type IN (${PERSON_ONLY.map(() => "?").join(", ")}) ORDER BY sequence LIMIT 20`)
  .all(...PERSON_ONLY) as { event_type: string; actor_id: string; rfp_id: string | null; related_object_id: string | null; event_at: string }[];
db.close();

const found = PERSON_ONLY.reduce((sum, t) => sum + (count.get(t) ?? 0), 0) + fields;
console.log(`${total} events read. Person-only acts by an agent: ${found}.`);
for (const t of PERSON_ONLY) console.log(`${String(count.get(t) ?? 0).padStart(7)}  ${t}`);
console.log(`${String(fields).padStart(7)}  extracted_fields.confirmed_by is an agent`);
console.log(`\nEvery event type an agent wrote (${byType.reduce((s, r) => s + r.n, 0)} events):`);
for (const r of byType) console.log(`${String(r.n).padStart(7)}  ${r.event_type}`);
if (examples.length) {
  console.log(`\nThe first ${examples.length}:`);
  for (const e of examples) console.log(`  ${e.event_at}  ${e.event_type}  ${e.actor_id}  rfp ${e.rfp_id ?? "-"}  ${e.related_object_id ?? ""}`);
}
