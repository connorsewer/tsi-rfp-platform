import type BetterSqlite3 from "better-sqlite3";
import { and, ne } from "drizzle-orm";
import { accounts, people, workflow_events } from "./schema";
import type { Db } from "./db";
import type { Tx } from "./tx";
import { log } from "../log/logger";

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
