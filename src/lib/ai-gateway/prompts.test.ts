import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { policy } from "@/config/policy";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { erasePerson } from "@/lib/people/erase";
import { firstSuperAdmin } from "@/lib/auth/accounts";
import { purge } from "@/lib/retention/purge";
import { keepPrompt, promptOf } from "./prompts";

const NOW = new Date("2026-10-09T15:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const run = (prompt_hash: string, generated_at: string, output: unknown, rfp_id: string | null = null) => ({
  correlation_id: "c", task_id: "AI-TASK-001", task_version: "1", schema_version: "1", kind: "generate" as const, provider: "openai" as const,
  model_id: "m", prompt_hash, status: "ok" as const, output, generated_at, rfp_id,
});

afterEach(() => {
  (policy.retention.ai_output_days as { status: string }).status = "pending_approval";
});

describe("the prompt behind each AI run (G-27b)", () => {
  it("keeps each prompt once, with its instructions stored once, and reads it back as sent", () => {
    const db = openDb(":memory:");
    keepPrompt(db, { prompt_hash: "a".repeat(64), task_id: "AI-TASK-001", task_version: "3", system: "You draft answers.", user: "Question 1" });
    keepPrompt(db, { prompt_hash: "a".repeat(64), task_id: "AI-TASK-001", task_version: "3", system: "You draft answers.", user: "Question 1" });
    keepPrompt(db, { prompt_hash: "b".repeat(64), task_id: "AI-TASK-001", task_version: "3", system: "You draft answers.", user: "Question 2" });
    expect(db.select().from(S.prompts).all()).toHaveLength(2);
    expect(db.select().from(S.prompt_texts).all()).toHaveLength(1);
    expect(promptOf(db, "b".repeat(64))).toMatchObject({ task_id: "AI-TASK-001", task_version: "3", system: "You draft answers.", user: "Question 2" });
    expect(promptOf(db, "c".repeat(64))).toBeNull();
  });

  it("never throws, so a run doesn't fail because its prompt couldn't be kept", () => {
    const db = openDb(":memory:");
    db.$client.exec("drop table prompts");
    expect(() => keepPrompt(db, { prompt_hash: "a".repeat(64), task_id: "t", task_version: "1", system: "s", user: "u" })).not.toThrow();
  });

  it("goes with the AI output it belongs to, once no run that keeps its output shares it", () => {
    const db = openDb(":memory:");
    const open = db.insert(S.rfp_opportunities).values({ rfp_name: "Open", issuer_name: "I" }).returning().get();
    for (const h of ["old", "shared", "open"]) keepPrompt(db, { prompt_hash: h.padEnd(64, "0"), task_id: "t", task_version: "1", system: "s", user: h });
    db.$client.prepare("update prompts set created_at = ?").run(ago(400));
    db.insert(S.ai_runs).values([
      run("old".padEnd(64, "0"), ago(400), { text: "x" }),
      run("shared".padEnd(64, "0"), ago(400), { text: "x" }),
      run("shared".padEnd(64, "0"), ago(10), { text: "y" }),
      run("open".padEnd(64, "0"), ago(400), { text: "z" }, open.rfp_id),
    ]).run();
    (policy.retention.ai_output_days as { status: string }).status = "approved";
    purge(db, { now: NOW, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "rfx-prompts-")) });
    expect(db.select({ h: S.prompts.prompt_hash }).from(S.prompts).all().map((r) => r.h.replace(/0+$/, "")).sort()).toEqual(["open", "shared"]);
  });

  it("has a person's details replaced when they are erased", () => {
    const db = openDb(":memory:");
    firstSuperAdmin(db, { name: "Nikki Parker", email: "nikki.parker@tsico.com", password: "correct horse battery staple" }, NOW);
    const maya = db.insert(S.people).values({ name: "Maya Chen", email: "maya.chen@tsico.com" }).returning().get();
    keepPrompt(db, { prompt_hash: "a".repeat(64), task_id: "t", task_version: "1", system: "Route to Maya Chen.", user: "Ask maya.chen@tsico.com about pricing." });
    const r = erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: "maya chen" }, NOW, null);
    expect(r.ok).toBe(true);
    const p = promptOf(db, "a".repeat(64))!;
    expect(`${p.system} ${p.user}`).not.toMatch(/maya/i);
  });
});
