import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { prompt_texts, prompts } from "@/lib/domain/schema";
import { log } from "@/lib/log/logger";
import { sha256Hex } from "@/lib/text/hash";

/**
 * G-27b. The prompt behind a run, kept once per distinct prompt_hash, so a run can be read back
 * (and run again) as it was sent. The system text is shared and stored once. A person's erasure
 * replaces their details in both texts, so a prompt read back after one differs from its hash.
 * Never throws: a run must not fail because its prompt couldn't be kept.
 */

export function keepPrompt(db: Db, p: { prompt_hash: string; task_id: string; task_version: string; system: string; user: string }): void {
  try {
    const system_hash = sha256Hex(p.system);
    db.insert(prompt_texts).values({ text_hash: system_hash, text: p.system }).onConflictDoNothing().run();
    db.insert(prompts).values({ prompt_hash: p.prompt_hash, task_id: p.task_id, task_version: p.task_version, system_hash, user: p.user }).onConflictDoNothing().run();
  } catch (err) {
    log.error("ai", "prompt not kept", { task_id: p.task_id, err });
  }
}

export interface KeptPrompt {
  prompt_hash: string;
  task_id: string;
  task_version: string;
  system: string;
  user: string;
  created_at: string;
}

/** The prompt as it was sent, or null when it wasn't kept (older runs, Ask turns, cleared by retention). */
export function promptOf(db: Db, prompt_hash: string): KeptPrompt | null {
  const row = db.select().from(prompts).where(eq(prompts.prompt_hash, prompt_hash)).get();
  if (!row) return null;
  const system = db.select().from(prompt_texts).where(eq(prompt_texts.text_hash, row.system_hash)).get()?.text ?? "";
  return { prompt_hash, task_id: row.task_id, task_version: row.task_version, system, user: row.user, created_at: row.created_at };
}
