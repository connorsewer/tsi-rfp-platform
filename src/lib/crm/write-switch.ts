import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { settings, workflow_events } from "@/lib/domain/schema";

/**
 * Audit A5-23. CRM write-back's off switch in the app, beside the CRM_WRITE=off variable. A super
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
    tx.insert(settings)
      .values({ key: KEY, value: next, updated_at: now.toISOString() })
      .onConflictDoUpdate({ target: settings.key, set: { value: next, updated_at: now.toISOString() } })
      .run();
    tx.insert(workflow_events)
      .values({
        correlation_id: `crm-write-${crypto.randomUUID()}`,
        actor_type: "user",
        actor_id: input.actor_id,
        event_type: "crm.write_switched",
        previous_state: was.off ? "off" : "on",
        new_state: input.off ? "off" : "on",
        related_object_type: "setting",
        related_object_id: KEY,
        event_at: now.toISOString(),
      })
      .run();
  });
  return { ok: true, message: input.off ? "Writing to the CRM is off. The sync still reads it." : "Writing to the CRM is on. The next sync writes what changed." };
}
