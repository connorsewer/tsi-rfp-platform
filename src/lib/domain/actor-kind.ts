import type BetterSqlite3 from "better-sqlite3";
import { and, ne, sql, type SQL } from "drizzle-orm";
import { accounts, people, workflow_events } from "./schema";
import type { Db } from "./db";
import type { Tx } from "./tx";
import { log } from "../log/logger";
import { DEMO_ACTOR_ID, signInOn } from "../shell/actor";

/**
 * D-447. Who acted, worked out from the actor id and never from the label a caller wrote. A person is an
 * account's id, a person's id (an outside expert on a review link), an erased colleague (`former.`), or
 * the one id from before sign-in ids existed. Everything else that is not an agent or the CRM is Signet.
 * The rule is never widened to make a test pass: a fixture that acts as a person seeds its `people` row.
 */
export type ActorKind = "person" | "agent" | "integration" | "system";

/** Ids people acted under before sign-in ids existed. Closed: a test fails if one is added. */
export const LEGACY_PERSON_IDS: ReadonlySet<string> = new Set(["Connor Laughlin"]);

/** The stored words for a kind, so `?actor_type=` links and the CSV keep the words they had. */
export const KIND_TYPE: Record<ActorKind, "user" | "integration" | "system"> = { person: "user", agent: "integration", integration: "integration", system: "system" };

export const isAgentActor = (actor_id: string) => actor_id.startsWith("agent.");

/**
 * The first part of Signet's own ids (`module.function`): every `src/lib` folder, plus the few that are not
 * one. A person's sign-in id never starts with one, so it can never be read as Signet's or an agent's.
 * `actor-kind.test.ts` holds this to the folders.
 */
export const MODULE_PREFIXES: ReadonlySet<string> = new Set([
  "actions", "activity", "agent", "ai-gateway", "ask-notes", "ask", "attached", "auth", "backup", "chain", "changes", "comments", "crm",
  "decide", "deps", "design", "domain", "draft", "email", "evals", "evidence", "exhibits", "export", "extract", "facts", "feedback",
  "format", "freshness", "go-no-go", "governance", "ingest", "insights", "intake", "keys", "library", "log", "media", "outcomes",
  "people", "policy", "portals", "radar", "retention", "retrieve", "review", "rfp", "settings", "shell", "text", "time", "today",
  "tour", "tsi", "write", "confidential", "forms", "measures", "proc", "walk", "scripts", "system", "former", "jobs", "response",
]);
export const startsWithModule = (actor_id: string) => MODULE_PREFIXES.has(actor_id.split(".")[0]) && actor_id.includes(".");

/** Every id that is a person, read once for a page or a read, never once per row. */
export function actorKinds(db: Db | Tx): ReadonlySet<string> {
  return new Set([
    ...db.select({ id: accounts.actor_id }).from(accounts).all().map((r) => r.id),
    ...db.select({ id: people.person_id }).from(people).all().map((r) => r.id),
    ...LEGACY_PERSON_IDS,
  ]);
}

export function kindOf(actor_id: string, persons: ReadonlySet<string>): ActorKind {
  if (isAgentActor(actor_id)) return "agent";
  if (persons.has(actor_id) || actor_id.startsWith("former.")) return "person";
  if (actor_id.startsWith("crm.")) return "integration";
  return "system";
}

type Stmt = BetterSqlite3.Statement<[string, string], unknown>;
const STORE = Symbol.for("signet.actor-kind.person-stmt");
/** One prepared statement per database handle, kept on `globalThis` so every module copy shares it (D-436 store). */
function personStmts(): WeakMap<BetterSqlite3.Database, Stmt> {
  const g = globalThis as { [STORE]?: WeakMap<BetterSqlite3.Database, Stmt> };
  return (g[STORE] ??= new WeakMap());
}

function clientOf(db: Db | Tx): BetterSqlite3.Database {
  return (db as unknown as { session: { client: BetterSqlite3.Database } }).session.client;
}

/** The kind of one actor, for the writer: one prepared lookup, no Set. */
export function kindAtWrite(db: Db | Tx, actor_id: string): ActorKind {
  if (isAgentActor(actor_id)) return "agent";
  if (actor_id.startsWith("former.") || LEGACY_PERSON_IDS.has(actor_id)) return "person";
  if (actor_id.startsWith("crm.")) return "integration";
  const client = clientOf(db);
  const stmts = personStmts();
  let stmt = stmts.get(client);
  if (!stmt) stmts.set(client, (stmt = client.prepare("select 1 from accounts where actor_id = ? union all select 1 from people where person_id = ? limit 1")));
  return stmt.get(actor_id, actor_id) ? "person" : "system";
}

/** True when the actor is a person, by the rule. For a one-off check; a page reads `actorKinds` once. */
export const isPersonActor = (db: Db | Tx, actor_id: string) => kindAtWrite(db, actor_id) === "person";

/**
 * The type the writer stores: always the rule's. A caller may leave it out. A caller that passed another word is a bug or a fixture
 * with no person row. Under test that fails loudly; live, it is logged and the rule's word is stored.
 */
export function storedActorType(db: Db | Tx, actor_id: string, given: string | undefined, event_type: string): "user" | "integration" | "system" {
  const type = KIND_TYPE[kindAtWrite(db, actor_id)];
  if (given !== undefined && type !== given) {
    const detail = { actor_id, given, type, event_type };
    if (process.env.VITEST) throw new Error(`Actor type mismatch (D-447): ${JSON.stringify(detail)}. Seed the person row, or pass the type the rule gives.`);
    log.warn("event_actor", "stored actor type differs from what the caller passed", detail);
  }
  return type;
}

/**
 * For an Undo check: an event a person, an agent or the CRM wrote. A proposal is left out: it is under the
 * person's id, stored as system before D-447 and as user after, and every Undo has its own check for it,
 * so both labels give the same answer.
 */
export const notSignetsOwn = () => and(ne(workflow_events.actor_type, "system"), ne(workflow_events.event_type, "proposed_change.proposed"));

/**
 * The rule in SQL, giving the stored words (`KIND_TYPE`), for a reader that filters or counts in the query.
 * Rows written before D-447 can carry another word; a reader uses this, never `actor_type`. `actor-kind.test.ts`
 * holds it to `kindOf` on every kind of id.
 */
export const typeByRule = (actor_id: SQL | typeof workflow_events.actor_id = workflow_events.actor_id) =>
  sql<"user" | "integration" | "system">`(case
    when substr(${actor_id}, 1, 6) = 'agent.' then 'integration'
    when substr(${actor_id}, 1, 7) = 'former.' or ${actor_id} in (${sql.join([...LEGACY_PERSON_IDS].map((id) => sql`${id}`), sql`, `)})
      or exists (select 1 from accounts where accounts.actor_id = ${actor_id})
      or exists (select 1 from people where people.person_id = ${actor_id}) then 'user'
    when substr(${actor_id}, 1, 4) = 'crm.' then 'integration'
    else 'system' end)`;

/**
 * With sign-in off every press is written as DEMO_ACTOR_ID. She is a person only when an account or People row
 * says so; without one her presses would be stored as Signet's and the Undo checks would skip her work. So a file
 * database opened with sign-in off always has her People row, unless an account or row already names her.
 * Never widens LEGACY_PERSON_IDS. Returns true when it added the row.
 */
export function ensureDemoActor(db: Db, signIn = process.env.SIGN_IN): boolean {
  if (signInOn(signIn) || kindAtWrite(db, DEMO_ACTOR_ID) === "person") return false;
  db.insert(people).values({ person_id: DEMO_ACTOR_ID, name: "Nikki Parker" }).onConflictDoNothing().run();
  log.info("event_actor", "added the sign-in-off actor's People row, so her presses are stored as a person's", { actor_id: DEMO_ACTOR_ID });
  return true;
}
