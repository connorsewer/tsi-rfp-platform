import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, settings } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { putSetting } from "@/lib/settings/put";

/**
 * D-552. The switch for the AI reader of proposals TSI sent (PDF and Excel). Off, every proposal is
 * read by the rules readers, as before. "Super admins" tries it on the files super admins add, and
 * "On" uses it for everyone. A super admin changes it in Settings › System; each change is one event
 * under the person's name. One settings row, no migration, the same way as the CRM's write switch.
 */

const KEY = "library.ai_reader";

export const AI_READER_MODES = ["off", "super_admins", "on"] as const;
export type AiReaderMode = (typeof AI_READER_MODES)[number];

export interface AiReaderSwitch {
  mode: AiReaderMode;
  changed_by: string | null;
  changed_at: string | null;
}

const OFF: AiReaderSwitch = { mode: "off", changed_by: null, changed_at: null };

export function aiReaderSwitch(db: Db): AiReaderSwitch {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  const stored = { ...OFF, ...((row?.value as Partial<AiReaderSwitch> | undefined) ?? {}) };
  return AI_READER_MODES.includes(stored.mode) ? stored : OFF;
}

/** Whether a file this person adds is read by the AI reader. */
export function aiReaderFor(db: Db, actor_id: string): boolean {
  const { mode } = aiReaderSwitch(db);
  if (mode === "on") return true;
  if (mode === "off") return false;
  const account = db.select({ role: accounts.role }).from(accounts).where(and(eq(accounts.actor_id, actor_id), isNull(accounts.turned_off_at))).get();
  return account?.role === "super_admin";
}

const SAID: Record<AiReaderMode, string> = {
  off: "The AI reader is off. Signet reads proposals the way it did before.",
  super_admins: "The AI reader is on for super admins. Signet reads proposals added by other people the way it did before.",
  on: "The AI reader is on for everyone.",
};

export function setAiReader(db: Db, input: { mode: AiReaderMode; actor_id: string }, now: Date = new Date()): { ok: boolean; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  if (!AI_READER_MODES.includes(input.mode)) return { ok: false, message: "Choose Off, Super admins or Everyone." };
  const was = aiReaderSwitch(db);
  if (was.mode === input.mode) return { ok: true, message: SAID[input.mode] };
  const next: AiReaderSwitch = { mode: input.mode, changed_by: input.actor_id, changed_at: now.toISOString() };
  db.transaction((tx) => {
    putSetting(tx, KEY, next, now.toISOString());
    recordEvent(tx, {
      correlation_id: `ai-reader-${crypto.randomUUID()}`,
      actor_type: "user",
      actor_id: input.actor_id,
      event_type: "library.ai_reader_switched",
      previous_state: was.mode,
      new_state: input.mode,
      related_object_type: "setting",
      related_object_id: KEY,
      event_at: now.toISOString(),
    });
  });
  return { ok: true, message: SAID[input.mode] };
}
