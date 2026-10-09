import { inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { accounts, people } from "@/lib/domain/schema";

/**
 * G-08. The operator keeps the platform: AI models and provider keys, backups, the page script
 * policy (G-32), CRM write-back, agent keys' lanes and wake addresses. Who it is lives in the server's
 * OPERATOR_EMAILS, so nobody can grant it from inside the app, an agent least of all (D-183).
 *
 * Unset, every super admin is an operator, as before G-08. Set, only a signed-in super admin whose
 * People email is on the list is one; with sign-in off, nobody is (the demo actor has no email).
 */

const norm = (email: string) => email.trim().toLowerCase();

/** The list, normalized, or null while OPERATOR_EMAILS is unset or empty. */
export function operatorEmails(env: string | undefined = process.env.OPERATOR_EMAILS): string[] | null {
  const list = (env ?? "").split(",").map(norm).filter(Boolean);
  return list.length ? [...new Set(list)] : null;
}

/** Whether an email is on the list. Fails closed on no email. */
export const listedEmail = (email: string | null | undefined, list: readonly string[]): boolean => !!email?.trim() && list.includes(norm(email));

/**
 * Whether a signed-in person operates. A person, never an agent; a super admin; with the list set,
 * signed in for real, their email on it, and no other account on the same address, so a second
 * account given it can't share it. A People row without an account doesn't count: it can't sign
 * in, and getting it an account is an invite to a listed address, which is the operator's.
 */
export function isOperator(
  db: Db,
  who: { role: string; email: string | null; actor_type?: "user" | "integration" },
  opts: { list: readonly string[] | null; signedIn: boolean },
): boolean {
  if (who.actor_type === "integration" || who.role !== "super_admin") return false;
  if (!opts.list) return true;
  if (!opts.signedIn || !listedEmail(who.email, opts.list)) return false;
  const holders = db
    .select({ n: sql<number>`count(*)` })
    .from(people)
    .innerJoin(accounts, sql`${accounts.person_id} = ${people.person_id}`)
    .where(sql`lower(trim(${people.email})) = ${norm(who.email!)}`)
    .get();
  return (holders?.n ?? 0) === 1;
}

/** The operators by name, from People rows whose email is on the list; never the addresses. */
export function operatorNames(db: Db | Tx, list: readonly string[]): string[] {
  if (!list.length) return [];
  const rows = db.select({ name: people.name, email: people.email }).from(people).where(inArray(sql`lower(trim(${people.email}))`, [...list])).all();
  return [...new Set(rows.map((r) => r.name))].sort();
}

const names = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`);

/** Who can, in words: "Connor Laughlin", or "the platform's operator" when no People row matches. */
export function operatorWho(db: Db | Tx, list: readonly string[]): string {
  const all = operatorNames(db, list);
  return all.length ? names(all) : "the platform's operator";
}

/** The refusal an act gives a super admin who doesn't operate. */
export const operatorOnly = (who: string) => `Only ${who} can change this. It keeps the platform running, so it isn't a super admin's change.`;

/**
 * Whether changing a People row's email touches the list: a listed address given to someone, or
 * taken from them. A super admin who could move an address onto their own row would become an
 * operator on the next request, so that change is the operator's.
 */
export function emailTouchesList(before: string | null | undefined, after: string | null | undefined, list: readonly string[] | null): boolean {
  if (!list) return false;
  const a = before?.trim() ? norm(before) : "";
  const b = after?.trim() ? norm(after) : "";
  return a !== b && (listedEmail(a, list) || listedEmail(b, list));
}

/** Whether a person, or an address about to be theirs, is on the list: inviting, re-inviting, changing the role of or turning off an operator is the operator's. */
export function personOnList(db: Db | Tx, input: { person_id?: string | null; email?: string | null }, list: readonly string[] | null): boolean {
  if (!list) return false;
  if (listedEmail(input.email, list)) return true;
  if (!input.person_id) return false;
  return listedEmail(personEmail(db, input.person_id), list);
}

/** A People row's email, or null. */
export function personEmail(db: Db | Tx, person_id: string): string | null {
  return db.select({ email: people.email }).from(people).where(sql`${people.person_id} = ${person_id}`).get()?.email ?? null;
}
