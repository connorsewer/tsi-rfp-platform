"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { invite, setRole, signOutEverywhere, turnOff, unlockAccount, type Role } from "@/lib/auth/accounts";
import { sql } from "drizzle-orm";
import { people } from "@/lib/domain/schema";
import { addPerson } from "@/lib/people/directory";
import { operator, superAdmin } from "@/lib/shell/me";
import { operatorEmails, personOnList } from "@/lib/shell/operator";
import { erasePerson, type EraseBlocker } from "@/lib/people/erase";

/**
 * D-089. Sign-in, on People and on Settings › Team: invite someone, change their role, sign them
 * out, or turn it off. Super admins only. From Team, someone not yet on the roster is added and
 * invited in one step (D-166).
 */
export interface AccountActionResult {
  ok: boolean;
  message: string;
  /** The one-time link, shown once. */
  link?: string;
  admin?: true;
  /** G-11b: the open work that stops an erasure, each with where to hand it over. */
  blockers?: EraseBlocker[];
}

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const role = (fd: FormData) => field(fd, "role") as Role;

async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

function refresh() {
  revalidatePath("/people");
  revalidatePath("/settings");
}

/**
 * G-08: an operator's account is the operator's to change. A sign-in link to their address, a new
 * role or turning them off would hand a super admin the platform's controls, or take them away.
 */
async function guardOperator(input: { person_id?: string | null; email?: string | null }): Promise<AccountActionResult | null> {
  if (!personOnList(getDb(), input, operatorEmails())) return null;
  const op = await operator();
  return op.ok ? null : op;
}

function done<T extends { ok: boolean; message: string }>(r: T): AccountActionResult {
  if (r.ok) refresh();
  return { ok: r.ok, message: r.message };
}

export async function inviteAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  if (!ACCOUNT_ROLE.includes(role(fd))) return { ok: false, message: "Pick a role." };
  const refused = await guardOperator({ person_id: field(fd, "person_id") || null, email: field(fd, "email") || null });
  if (refused) return refused;
  const db = getDb();
  let person_id = field(fd, "person_id");
  if (!person_id) {
    // Someone new: they go on the roster with the email they'll sign in with.
    const email = field(fd, "email");
    if (!email) return { ok: false, message: "Add the email they'll sign in with." };
    const known = db.select({ id: people.person_id }).from(people).where(sql`lower(${people.email}) = ${email.toLowerCase()}`).get();
    if (known) person_id = known.id;
    else {
      const added = addPerson(db, { name: field(fd, "name"), email, actor_id: gate.me.actorId });
      if (!added.ok || !added.person_id) return { ok: false, message: added.message };
      person_id = added.person_id;
    }
  }
  const r = invite(db, { person_id, role: role(fd), actor_id: gate.me.actorId, email: field(fd, "email") || null });
  if (!r.ok || !r.token) return { ok: false, message: r.message };
  refresh();
  return { ok: true, message: r.message, link: `${await origin()}/welcome/${r.token}` };
}

export async function setRoleAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const refused = await guardOperator({ person_id: field(fd, "person_id") });
  if (refused) return refused;
  return done(setRole(getDb(), { person_id: field(fd, "person_id"), role: role(fd), actor_id: gate.me.actorId }));
}

export async function signOutEverywhereAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(signOutEverywhere(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId }));
}

export async function turnOffAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const refused = await guardOperator({ person_id: field(fd, "person_id") });
  if (refused) return refused;
  return done(turnOff(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId }));
}

/** G-07a. Lift a sign-in lock before it runs out, from the super admin's Today. */
export async function unlockAccountAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const r = done(unlockAccount(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId }));
  if (r.ok) revalidatePath("/today");
  return r;
}

/** G-11b. Erase a person who asked to be forgotten. The typed name is the confirmation; never an Ask act. */
export async function erasePersonAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  // Erasing an operator takes an operator, as turning one off does.
  const refused = await guardOperator({ person_id: field(fd, "person_id") });
  if (refused) return refused;
  const r = erasePerson(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId, confirm: field(fd, "confirm") });
  if (r.ok) refresh();
  return { ok: r.ok, message: r.message, ...(!r.ok && r.blockers ? { blockers: r.blockers } : {}) };
}
