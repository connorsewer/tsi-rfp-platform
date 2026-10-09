"use server";

import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { composeAnswer, type ComposedAnswer } from "@/lib/library/ask";
import { reader } from "@/lib/shell/me";

/**
 * Audit A-01. A suggested answer from the entries shown. Nothing is saved but the run's own row.
 * Viewers may use it; the run is charged to whoever asked (D-182), never to the system (G-03).
 */
export async function composeLibraryAnswer(question: string, ids: string[]): Promise<{ ok: true; answer: ComposedAnswer } | { ok: false; message: string }> {
  const gate = await reader();
  if (!gate.ok) return { ok: false, message: gate.message };
  const q = question.trim().slice(0, 1_000);
  if (!q) return { ok: false, message: "Ask a question first." };
  try {
    const r = await composeAnswer(getDb(), gateway, q, ids.slice(0, 5), `ask-${randomUUID()}`, gate.me.actorId);
    return "refused" in r ? { ok: false, message: r.refused } : { ok: true, answer: r };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}
