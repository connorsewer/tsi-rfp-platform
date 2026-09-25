import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, settings, workflow_events } from "@/lib/domain/schema";
import { mailer, siteUrl, type Env, type Mailer } from "./mailer";

/**
 * D-142. Whether the app emails people. One setting with an owner: Joana by default, changed by a
 * super admin. The owner or any super admin turns it on or off on Settings › System. It starts
 * off, and it only sends once the server has a relay (mailer.ts) and knows its own address.
 */

const KEY = "email.people";

interface Stored {
  on: boolean;
  owner_person_id: string | null;
  changed_by: string | null;
  changed_at: string | null;
}

export interface EmailOwner {
  person_id: string;
  name: string;
  email: string | null;
}

export interface EmailSetting extends Stored {
  owner: EmailOwner | null;
}

const OFF: Stored = { on: false, owner_person_id: null, changed_by: null, changed_at: null };

function stored(db: Db): Stored {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  return row ? { ...OFF, ...(row.value as Partial<Stored>) } : OFF;
}

/** Joana, the owner Connor named, until a super admin picks someone else. */
function defaultOwner(db: Db): EmailOwner | null {
  return db.select({ person_id: people.person_id, name: people.name, email: people.email }).from(people).where(sql`lower(${people.name}) like 'joana%'`).orderBy(people.created_at).limit(1).get() ?? null;
}

export function emailSetting(db: Db): EmailSetting {
  const s = stored(db);
  const picked = s.owner_person_id ? db.select({ person_id: people.person_id, name: people.name, email: people.email }).from(people).where(eq(people.person_id, s.owner_person_id)).get() : null;
  return { ...s, owner: picked ?? defaultOwner(db) };
}

export type EmailState = "on" | "off" | "not_set_up";

/** On, off, or on in the app but missing what the server needs to send. */
export function emailState(db: Db, m: Mailer = mailer(), env: Env = process.env): EmailState {
  if (!emailSetting(db).on) return "off";
  return m.configured() && siteUrl(env) ? "on" : "not_set_up";
}

export const emailOn = (db: Db, m: Mailer = mailer(), env: Env = process.env) => emailState(db, m, env) === "on";

/** Whether this person may turn email on or off: the owner, or a super admin (the caller checks that). */
export function ownsEmail(db: Db, person_id: string): boolean {
  return emailSetting(db).owner?.person_id === person_id;
}

function save(db: Db, next: Stored, actor_id: string, previous: Stored, what: string, now: Date) {
  db.insert(settings)
    .values({ key: KEY, value: next, updated_at: now.toISOString() })
    .onConflictDoUpdate({ target: settings.key, set: { value: next, updated_at: now.toISOString() } })
    .run();
  db.insert(workflow_events)
    .values({
      correlation_id: `email-${crypto.randomUUID()}`,
      actor_type: "user",
      actor_id,
      event_type: "email.setting_changed",
      previous_state: previous.on ? "on" : "off",
      new_state: next.on ? "on" : "off",
      reason: what,
      related_object_type: "setting",
      related_object_id: KEY,
      metadata: { owner_person_id: next.owner_person_id },
    })
    .run();
}

export function setEmailOn(db: Db, input: { on: boolean; actor_id: string }, now: Date = new Date()): { ok: boolean; message: string } {
  const previous = stored(db);
  if (previous.on === input.on) return { ok: true, message: input.on ? "Email is already on." : "Email is already off." };
  save(db, { ...previous, on: input.on, changed_by: input.actor_id, changed_at: now.toISOString() }, input.actor_id, previous, input.on ? "turned on" : "turned off", now);
  return { ok: true, message: input.on ? "Email is on. Links go out by email as they're made." : "Email is off. Links are shown to copy, and nothing is emailed." };
}

export function setEmailOwner(db: Db, input: { person_id: string; actor_id: string }, now: Date = new Date()): { ok: boolean; message: string } {
  const person = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!person) return { ok: false, message: "Pick someone from People." };
  const previous = stored(db);
  save(db, { ...previous, owner_person_id: person.person_id, changed_by: input.actor_id, changed_at: now.toISOString() }, input.actor_id, previous, `owner set to ${person.name}`, now);
  return { ok: true, message: `${person.name} owns email now.` };
}
