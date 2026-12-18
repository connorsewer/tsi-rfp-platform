/**
 * `npx tsx scripts/expert-asks.ts <rfp id or part of its name>` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/expert-asks.ts "Minnesota"`)
 *
 * D-549 (Signet Lite B7), step 0: how each expert ask on an RFP ended, so the fix covers the path that took an item off
 * someone's link. Opens the database DATABASE_PATH names read-only: no migration, no write, no model.
 * Prints labels, kinds, first names, states and times. Never a question's words, an answer or a note.
 *
 * For each requirement asked of anyone: each ask (who, gate or question, from a document or not, its state, its
 * verdict when a gate), each of its link items (whose, open, completed, taken back or expired, and when), and the
 * events on the ask in order. A requirement asked of two or more people is marked "shared".
 */
import Database from "better-sqlite3";

// Imports are hoisted, so this runs after them; DATABASE_PATH is read below, after it.
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}

const wanted = process.argv[2]?.trim();
if (!wanted) {
  console.error('Name the RFP: npx tsx scripts/expert-asks.ts "<rfp id or part of its name>"');
  process.exit(1);
}
const db = new Database(process.env.DATABASE_PATH ?? "./data/rfp.sqlite", { readonly: true, fileMustExist: true });

const rfps = db.prepare("select rfp_id, rfp_name from rfp_opportunities where rfp_id = ? or rfp_name like ? order by created_at").all(wanted, `%${wanted}%`) as Array<{ rfp_id: string; rfp_name: string }>;
if (rfps.length === 0) {
  console.log("No RFP matches.");
  process.exit(0);
}

const first = (name: string | null) => (name ?? "someone").split(/\s+/)[0];
const day = (iso: string | null) => (iso ? iso.slice(0, 16).replace("T", " ") : "-");

type Ask = { id: string; requirement_id: string | null; label: string | null; person: string | null; status: string; verdict: string | null; answered_at: string | null; document: string | null; gate: number };
type Item = { review_id: string; target_type: string; person: string | null; status: string; created_at: string; completed_at: string | null; revoked_at: string | null; revoked_by: string | null; expires_at: string };
type Ev = { event_type: string; event_at: string; actor_id: string; previous_state: string | null; new_state: string | null; reason_set: number; metadata: string | null };

for (const { rfp_id, rfp_name } of rfps) {
  console.log(`\n${rfp_name} (${rfp_id})`);
  const asks = db
    .prepare(
      `select q.sme_question_id as id, q.requirement_id, r.source_label as label, p.name as person, q.status, q.verdict, q.answered_at,
              q.expert_document_id as document, exists(select 1 from requirement_gates g where g.requirement_id = q.requirement_id and g.final_disposition != 'not_a_gate') as gate
         from sme_questions q left join requirements r on r.requirement_id = q.requirement_id left join people p on p.person_id = q.sme_person_id
        where q.rfp_id = ? order by r.source_label, q.created_at`,
    )
    .all(rfp_id) as Ask[];
  if (!asks.length) {
    console.log("  No expert asks.");
    continue;
  }
  const items = db.prepare(
    // A link on the answer can carry the question too (review_requests.sme_question_id).
    `select rr.review_id, rr.target_type, p.name as person, rr.status, rr.created_at, rr.completed_at, rr.revoked_at, rr.revoked_by, rr.expires_at
       from review_requests rr left join people p on p.person_id = rr.reviewer_person_id
      where (rr.target_type = 'sme_question' and rr.target_id = ?) or rr.sme_question_id = ? order by rr.created_at`,
  );
  // The reason is a person's words: only whether there is one.
  const events = db.prepare(
    `select event_type, event_at, actor_id, previous_state, new_state, reason is not null and reason != '' as reason_set, metadata
       from workflow_events where related_object_id = ? order by sequence`,
  );
  // The events on one link item (a take-back, a put-back), by the review id their metadata names.
  const itemEvents = db.prepare(
    `select event_type, event_at, actor_id, previous_state, new_state, reason is not null and reason != '' as reason_set, metadata
       from workflow_events where related_object_id = ? or json_extract(metadata, '$.review_id') = ? order by sequence`,
  );
  // A code ("approved_without_expert") prints; a person's words never do.
  const code = (m: Record<string, unknown>) => (typeof m.reason === "string" && /^[a-z_]+$/.test(m.reason) ? m.reason : typeof m.reason === "string" ? "with a reason" : null);
  const line = (e: Ev, indent: string) => {
    const m = e.metadata ? (JSON.parse(e.metadata) as Record<string, unknown>) : {};
    const why = code(m);
    const marks = [m.taken_back ? "taken back" : null, m.reverses ? "an Undo" : null].filter(Boolean).join(", ");
    console.log(`${indent}${day(e.event_at)}  ${e.event_type}  ${e.previous_state ?? "-"} -> ${e.new_state ?? "-"}  by ${e.actor_id}${why ? `  (${why})` : ""}${marks ? `  [${marks}]` : ""}${e.reason_set ? "  (with a reason)" : ""}`);
  };
  const byRow = new Map<string, Ask[]>();
  for (const a of asks) byRow.set(a.requirement_id ?? `none:${a.id}`, [...(byRow.get(a.requirement_id ?? `none:${a.id}`) ?? []), a]);
  let shared = 0;
  for (const [, row] of byRow) {
    const people = new Set(row.map((a) => a.person));
    if (people.size > 1) shared++;
    console.log(`\n  ${row[0].label ?? "(no row)"}${people.size > 1 ? "  shared" : ""}`);
    for (const a of row) {
      console.log(`    ${first(a.person)}: ${a.gate ? "gate" : "question"}${a.document ? " from a document" : ""}, ${a.status}${a.verdict ? `, says ${a.verdict}` : ""}${a.answered_at ? `, answered ${day(a.answered_at)}` : ""}  ask ${a.id.slice(0, 8)}`);
      for (const i of items.all(a.id, a.id) as Item[]) {
        console.log(`      link item ${i.review_id.slice(0, 8)} (${i.target_type}) for ${first(i.person)}: ${i.status}, made ${day(i.created_at)}${i.completed_at ? `, done ${day(i.completed_at)}` : ""}${i.revoked_at ? `, taken off ${day(i.revoked_at)} by ${i.revoked_by}` : ""}, ends ${day(i.expires_at)}`);
        for (const e of itemEvents.all(i.review_id, i.review_id) as Ev[]) line(e, "        ");
      }
      console.log("      on the ask:");
      for (const e of events.all(a.id) as Ev[]) line(e, "        ");
    }
  }
  console.log(`\n  ${asks.length} asks on ${byRow.size} rows; ${shared} rows asked of two or more people.`);
}
