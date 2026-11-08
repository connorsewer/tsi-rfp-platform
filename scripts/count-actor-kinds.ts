/**
 * `npx tsx scripts/count-actor-kinds.ts [--proposals]` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/count-actor-kinds.ts --proposals`)
 *
 * D-447. Opens the database DATABASE_PATH names read-only, so it runs no migration and writes nothing.
 * Practice RFPs count too. It needs only better-sqlite3, so it runs the same on a copy of the database.
 *
 * With no flag: every distinct actor id, its stored actor_type, the kind the D-447 rule gives it, and how
 * many events it has; the ids whose stored type and rule disagree are listed first.
 *
 * With --proposals: each `proposed_change.proposed` event a person's id wrote but that is stored as system
 * (42 on live on 11-08), with its RFP, date, person and source, and whether it can be shown to be that
 * person's press. A row is a press only with proof: the change came from Ask's chat or a Word upload (a
 * person's own act), the job that made it was started by that person, or an earlier event in the same
 * batch is that person's own act. Every other row stays Signet's on Activity.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";

type Kind = "person" | "agent" | "integration" | "system";
const LEGACY_PERSON_IDS = new Set(["Connor Laughlin"]);
const STORED: Record<Kind, string> = { person: "user", agent: "integration", integration: "integration", system: "system" };

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const ids = (sql: string) => (db.prepare(sql).all() as { id: string }[]).map((r) => r.id);
const persons = new Set([...ids("SELECT actor_id AS id FROM accounts"), ...ids("SELECT person_id AS id FROM people"), ...LEGACY_PERSON_IDS]);
const kindOf = (id: string): Kind =>
  id.startsWith("agent.") ? "agent" : persons.has(id) || id.startsWith("former.") ? "person" : id.startsWith("crm.") ? "integration" : "system";

if (process.argv.includes("--proposals")) {
  const rows = db
    .prepare(
      `SELECT e.sequence, e.event_id, e.event_at, e.actor_id, e.correlation_id, e.metadata, r.rfp_name,
              (SELECT 1 FROM practice_rfps p WHERE p.rfp_id = e.rfp_id) AS practice
         FROM workflow_events e LEFT JOIN rfp_opportunities r ON r.rfp_id = e.rfp_id
        WHERE e.event_type = 'proposed_change.proposed' AND e.actor_type = 'system'
        ORDER BY e.sequence`,
    )
    .all() as { sequence: number; event_id: string; event_at: string; actor_id: string; correlation_id: string; metadata: string; rfp_name: string | null; practice: number | null }[];
  const job = db.prepare(`SELECT json_extract(payload, '$.actor_id') AS by, kind FROM jobs WHERE correlation_id = ? LIMIT 1`);
  const before = db.prepare(`SELECT event_type FROM workflow_events WHERE correlation_id = ? AND actor_id = ? AND actor_type = 'user' AND sequence < ? ORDER BY sequence DESC LIMIT 1`);
  const people = rows.filter((r) => kindOf(r.actor_id) === "person");
  let pressed = 0;
  console.log(`${people.length} proposals by a person's id stored as system (of ${rows.length} stored as system).`);
  console.log(["#", "date (UTC)", "RFP", "person", "source", "press?", "proof", "event id"].join("\t"));
  for (const r of people) {
    const source = String((JSON.parse(r.metadata || "{}") as { source?: unknown }).source ?? "?");
    const j = job.get(r.correlation_id) as { by: string | null; kind: string } | undefined;
    const b = before.get(r.correlation_id, r.actor_id, r.sequence) as { event_type: string } | undefined;
    const proof =
      source === "chat" ? "came from Ask's chat, the person's own ask"
      : source === "word" ? "came from the person's Word upload"
      : j && j.by === r.actor_id ? `job ${j.kind} started by them`
      : b ? `their own ${b.event_type} earlier in the batch`
      : null;
    if (proof) pressed++;
    console.log([r.sequence, r.event_at.slice(0, 16).replace("T", " "), `${r.rfp_name ?? "(no RFP)"}${r.practice ? " (practice)" : ""}`, r.actor_id, source, proof ? "yes" : "no, stays Signet", proof ?? "-", r.event_id].join("\t"));
  }
  console.log(`\n${pressed} shown to be a press; ${people.length - pressed} stay Signet's.`);
} else {
  const rows = db.prepare(`SELECT actor_id AS id, actor_type AS type, count(*) AS n FROM workflow_events GROUP BY actor_id, actor_type`).all() as { id: string; type: string; n: number }[];
  const out = rows.map((r) => ({ ...r, kind: kindOf(r.id), agrees: STORED[kindOf(r.id)] === r.type }));
  out.sort((a, b) => Number(a.agrees) - Number(b.agrees) || b.n - a.n || a.id.localeCompare(b.id));
  console.log(`${out.length} actor ids and stored types; ${out.filter((r) => !r.agrees).length} disagree with the rule (${out.filter((r) => !r.agrees).reduce((s, r) => s + r.n, 0)} events).`);
  for (const r of out) console.log(`${r.agrees ? " " : "!"} ${String(r.n).padStart(7)}  ${r.type.padEnd(11)} -> ${r.kind.padEnd(11)} ${r.id}`);
}
db.close();
