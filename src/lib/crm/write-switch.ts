import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { putSetting } from "@/lib/settings/put";

/**
 * CRM write-back's off switch in the app, beside the CRM_WRITE=off variable. A super
 * admin turns it off or back on from Settings › CRM; the five-minute sync and a person's write both
 * honour it. One settings row, no migration; each change is one event under the person's name.
 */

const KEY = "crm.write";

interface Stored {
  off: boolean;
  changed_by: string | null;
  changed_at: string | null;
}

const ON: Stored = { off: false, changed_by: null, changed_at: null };

export interface CrmWriteSwitch extends Stored {
  /** CRM_WRITE=off on the server: off whatever the app says, and only the server turns it back on. */
  env_off: boolean;
}

export function crmWriteSwitch(db: Db, env: Record<string, string | undefined> = process.env): CrmWriteSwitch {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  return { ...ON, ...((row?.value as Partial<Stored> | undefined) ?? {}), env_off: env.CRM_WRITE === "off" };
}

/** Whether a super admin turned write-back off in the app (the server's variable is read separately). */
export const crmWriteSwitchedOff = (db: Db): boolean => crmWriteSwitch(db).off;

export function setCrmWriteOff(db: Db, input: { off: boolean; actor_id: string }, now: Date = new Date()): { ok: boolean; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const was = crmWriteSwitch(db);
  if (was.off === input.off) return { ok: true, message: input.off ? "Writing to the CRM is already off." : "Writing to the CRM is already on." };
  const next: Stored = { off: input.off, changed_by: input.actor_id, changed_at: now.toISOString() };
  db.transaction((tx) => {
    putSetting(tx, KEY, next, now.toISOString());
    recordEvent(tx, {
      correlation_id: `crm-write-${crypto.randomUUID()}`,
      actor_type: "user",
      actor_id: input.actor_id,
      event_type: "crm.write_switched",
      previous_state: was.off ? "off" : "on",
      new_state: input.off ? "off" : "on",
      related_object_type: "setting",
      related_object_id: KEY,
      event_at: now.toISOString(),
    });
  });
  return { ok: true, message: input.off ? "Writing to the CRM is off. The sync still reads it." : "Writing to the CRM is on. The next sync writes what changed." };
}

/**
 * D-249. The fields Signet owns that write-back added later (Proposal Lead, RFP Analyst, Complexity,
 * First Draft Ready Date, Reason for Pass) have their own switch, off until a super admin has seen
 * them in the preview and turns them on. Off, the preview lists them as waiting and nothing writes them.
 */
const OWNED_KEY = "crm.write_owned";

interface OwnedStored {
  on: boolean;
  changed_by: string | null;
  changed_at: string | null;
}

export function crmOwnedWrites(db: Db): OwnedStored {
  const row = db.select().from(settings).where(eq(settings.key, OWNED_KEY)).get();
  return { on: false, changed_by: null, changed_at: null, ...((row?.value as Partial<OwnedStored> | undefined) ?? {}) };
}

export function setCrmOwnedWrites(db: Db, input: { on: boolean; actor_id: string }, now: Date = new Date()): { ok: boolean; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const was = crmOwnedWrites(db);
  if (was.on === input.on) return { ok: true, message: input.on ? "Signet's own fields are already written." : "Signet's own fields are already left out." };
  const next: OwnedStored = { on: input.on, changed_by: input.actor_id, changed_at: now.toISOString() };
  db.transaction((tx) => {
    putSetting(tx, OWNED_KEY, next, now.toISOString());
    recordEvent(tx, {
      correlation_id: `crm-write-${crypto.randomUUID()}`,
      actor_type: "user",
      actor_id: input.actor_id,
      event_type: "crm.owned_writes_switched",
      previous_state: was.on ? "on" : "off",
      new_state: input.on ? "on" : "off",
      related_object_type: "setting",
      related_object_id: OWNED_KEY,
      event_at: now.toISOString(),
    });
  });
  return {
    ok: true,
    message: input.on
      ? "Signet's own fields are on: the next write sends the lead, analyst, complexity, first draft date and pass reason."
      : "Signet's own fields are off. The stage, outcome and dates are still written.",
  };
}
