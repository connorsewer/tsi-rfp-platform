import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { refreshes } from "./server";

/**
 * D-430. A refused act changed nothing, so `serverAction` sends no fresh page for it (a fresh page threw away an
 * editor's unsaved words). This holds every definition to that: each runs against a seeded RFP with an input that
 * names nothing that exists, and whenever it answers `ok: false` no table may have changed. A new definition is in
 * the registry, so it is in this test. Refusals that need more set-up have their own fixtures below.
 */

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("ASK_ACTS", "on");
  vi.stubEnv("CRM_WRITE", "off");
  vi.stubEnv("EMAIL", "off");
  // Nothing here reaches outside the app: a watch of a buyer's portal, a CRM call or a mail is refused at the wire.
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in this test");
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const NIKKI = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin" } as const;
const atButton: Principal = { ...NIKKI, via: "button", correlation_id: "b-refuse" };

/** No model call is made in a refusal; one that tries is a run, not a refusal, and is left out. */
const gateway = {
  generate: async () => {
    throw new Error("no model in this test");
  },
  judge: async () => {
    throw new Error("no model in this test");
  },
} as unknown as AiGateway;

function seed(): { db: Db; rfp_id: string; requirement_id: string } {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-nikki", name: "Nikki Parker" }).run();
  db.insert(S.accounts).values({ person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin" }).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Describe MFA.", normalized_requirement: "describe mfa.", category: "security", kind: "question", source_label: "4.01" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "TSI uses MFA.", status: "drafted" }).run();
  return { db, rfp_id, requirement_id: q.requirement_id };
}

/** Every table's rows, hashed: what "nothing changed" is checked against. */
function snapshot(db: Db): Map<string, string> {
  const names = (db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' AND name NOT LIKE '__drizzle%'").all() as Array<{ name: string }>).map((r) => r.name);
  return new Map(names.map((n) => [n, createHash("sha256").update(JSON.stringify(db.$client.prepare(`SELECT * FROM "${n}"`).all())).digest("hex")] as const));
}

function changed(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...after].filter(([n, h]) => before.get(n) !== h).map(([n]) => n);
}

type Json = { type?: string | string[]; properties?: Record<string, Json>; required?: string[]; enum?: unknown[]; const?: unknown; anyOf?: Json[]; oneOf?: Json[]; items?: Json; minItems?: number; minimum?: number; format?: string };

/** A value that fits the schema and names nothing that exists: ids that are not there, the first choice of a list. */
function fill(s: Json | undefined, rfp_id: string): unknown {
  if (!s) return null;
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  const alt = s.anyOf ?? s.oneOf;
  if (alt?.length) return fill(alt.find((a) => a.type !== "null") ?? alt[0], rfp_id);
  const type = Array.isArray(s.type) ? (s.type.find((t) => t !== "null") ?? s.type[0]) : s.type;
  switch (type) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(s.properties ?? {})) out[k] = k === "rfp_id" ? rfp_id : fill(v, rfp_id);
      return out;
    }
    case "array":
      return Array.from({ length: s.minItems ?? 0 }, () => fill(s.items, rfp_id));
    case "string":
      return s.format === "date" ? "2026-11-20" : s.format === "date-time" ? "2026-11-20T12:00:00.000Z" : "not-there";
    case "integer":
    case "number":
      return Math.max(1, s.minimum ?? 1) + 98;
    case "boolean":
      return false;
    default:
      return null;
  }
}

const defs = Object.values(REGISTRY) as unknown as ActionDef[];

describe("a refused act changes no table (D-430)", () => {
  it.each(defs.map((d) => [d.name, d] as const))("%s", async (_name, def) => {
    const { db, rfp_id } = seed();
    let input: unknown;
    try {
      input = fill(z.toJSONSchema(def.input as z.ZodType, { unrepresentable: "any", io: "input" }) as Json, rfp_id);
    } catch {
      input = { rfp_id };
    }
    const before = snapshot(db);
    let result: unknown;
    try {
      result = await runAction(def, atButton, input, { db, gateway });
    } catch {
      return; // Threw rather than refused: not this test's subject.
    }
    if ((result as { ok?: unknown })?.ok !== false) return;
    expect(changed(before, snapshot(db)), (result as { message?: string }).message).toEqual([]);
    expect(refreshes(result)).toBe((result as { refresh?: unknown }).refresh === true);
  });
});

describe("refusals that need set-up change no table either", () => {
  const edit = REGISTRY.answer_edit as unknown as ActionDef;
  const write = REGISTRY.answer_write as unknown as ActionDef;
  const approve = REGISTRY.answer_approve as unknown as ActionDef;

  it("an edit of a version someone replaced is moved_on, names them, and writes nothing", async () => {
    const s = seed();
    s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, response_text: "TSI uses hardware MFA.", status: "drafted", edited_by: "nikki.parker" }).run();
    const before = snapshot(s.db);
    const r = await runAction(edit, atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 1, response_text: "My words." }, { db: s.db, gateway });
    expect(r).toMatchObject({ ok: false, code: "moved_on", saved_first: { version: 2, by: "Nikki Parker", words: "TSI uses hardware MFA." } });
    expect((r as { message: string }).message).not.toContain("nikki.parker");
    expect(changed(before, snapshot(s.db))).toEqual([]);
    expect(refreshes(r)).toBe(false);
  });

  it("writing where the drafter wrote version 1 meanwhile is moved_on, and writes nothing", async () => {
    const s = seed();
    const before = snapshot(s.db);
    const r = await runAction(write, atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, response_text: "My words." }, { db: s.db, gateway });
    expect(r).toMatchObject({ ok: false, code: "moved_on", saved_first: { version: 1, by: "Signet", drafted: true } });
    expect(changed(before, snapshot(s.db))).toEqual([]);
  });

  it("approving on a closed RFP refuses and writes nothing", async () => {
    const s = seed();
    s.db.update(S.rfp_opportunities).set({ lifecycle_state: "won_closed" }).run();
    const before = snapshot(s.db);
    const r = await runAction(approve, atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 1, override_reason: null }, { db: s.db, gateway });
    expect(r).toMatchObject({ ok: false });
    expect(changed(before, snapshot(s.db))).toEqual([]);
    expect(refreshes(r)).toBe(false);
  });
});
