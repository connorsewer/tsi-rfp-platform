import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { ASK_FIXTURE_NOW, seedAskFixture, type AskFixture, type AskRfp } from "@/lib/ask/eval/fixture";
import { readView, VIEWS } from "@/lib/ask/views";
import { openDb, type Db } from "@/lib/domain/db";
import { exportPage } from "@/lib/export/export-page";
import { requirementsView } from "@/lib/extract/requirements-view";
import { answersPage } from "@/lib/write/answers-page";

/**
 * D-617 step 1. What every act (its preview and its run) every Ask view and the bid pages' loaders do today, written to a file the PR diff shows. A refactor that
 * claims to change no behavior leaves both files byte for byte equal; a change that means to alter behavior updates
 * them with `vitest -u`, and the reviewer reads the difference. Each act runs on its own copy of the Ask fixture, at
 * the fixture's clock, as the super admin at a button, with an input filled from its schema and the fixture's ids.
 * An act no filled input can run still records its refusal, which is behavior too. A PR that reworks an act first
 * gives it an input that runs (INPUTS below) when its snapshot says it refused.
 */

const RFP_ORDER: readonly AskRfp[] = ["DRAFT", "PLAN", "DECIDE", "TRIAGE"];

/** Inputs set by hand, by act, where the schema and the fixture's first rows do not make one that runs. */
const INPUTS: Partial<Record<string, (fx: AskFixture, rfp_id: string) => unknown>> = {};

const gateway = {
  generate: () => Promise.reject(new Error("no model in the behavior snapshot")),
  judge: () => Promise.reject(new Error("no model in the behavior snapshot")),
  embed: () => Promise.reject(new Error("no model in the behavior snapshot")),
} as unknown as AiGateway;

type Json = { type?: string | string[]; properties?: Record<string, Json>; enum?: unknown[]; const?: unknown; anyOf?: Json[]; oneOf?: Json[]; items?: Json; minItems?: number; minimum?: number; format?: string };

let seeded: Buffer;
let fx: AskFixture;

beforeAll(() => {
  // A provider setting changes prices and tiers the pages read, so none reaches the snapshot from the machine it runs on.
  for (const key of Object.keys(process.env)) if (/^(AI_|OPENAI_|ANTHROPIC_|AZURE_|GOOGLE_|TYPESAFE_)/.test(key)) vi.stubEnv(key, undefined);
  vi.stubEnv("ASK", "on");
  vi.stubEnv("ASK_ACTS", "on");
  vi.stubEnv("CRM_WRITE", "off");
  vi.stubEnv("EMAIL", "off");
  vi.stubEnv("EMBEDDINGS", "off");
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in the behavior snapshot")));
  vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
  const db = openDb(":memory:");
  fx = seedAskFixture(db, ASK_FIXTURE_NOW);
  seeded = db.$client.serialize();
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function copy(): Db {
  vi.setSystemTime(ASK_FIXTURE_NOW);
  return openDb(":memory:", seeded);
}

const atButton = (): Principal => ({ person_id: fx.people.SA.person_id, actor_id: fx.people.SA.actor_id, role: fx.people.SA.role, via: "button", correlation_id: "snapshot" });

type Col = { table: string; pk: boolean; hasRfp: boolean };

/** Where each column lives: tables whose primary key it is come first. */
function columns(db: Db): Map<string, Col[]> {
  const tables = (db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' AND name NOT LIKE '__drizzle%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
  const out = new Map<string, Col[]>();
  for (const table of tables) {
    const info = db.$client.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; pk: number }>;
    const hasRfp = info.some((c) => c.name === "rfp_id");
    for (const c of info) out.set(c.name, [...(out.get(c.name) ?? []), { table, pk: c.pk > 0, hasRfp }]);
  }
  for (const list of out.values()) list.sort((a, b) => Number(b.pk) - Number(a.pk));
  return out;
}

const PERSON_KEYS = new Set(["person_id", "owner_id", "writer_id", "expert_id", "assignee_id", "keeper_id", "reviewer_id"]);

function idFor(db: Db, cols: Map<string, Col[]>, key: string, rfp_id: string): string {
  if (key === "rfp_id") return rfp_id;
  if (PERSON_KEYS.has(key)) return fx.people.W1.person_id;
  for (const c of cols.get(key) ?? []) {
    const where = c.hasRfp ? ` WHERE rfp_id = ?` : "";
    const row = db.$client.prepare(`SELECT "${key}" AS v FROM "${c.table}"${where} ORDER BY rowid LIMIT 1`).get(...(c.hasRfp ? [rfp_id] : [])) as { v: unknown } | undefined;
    if (typeof row?.v === "string") return row.v;
  }
  return "not-there";
}

function fill(db: Db, cols: Map<string, Col[]>, s: Json | undefined, rfp_id: string, key = ""): unknown {
  if (!s) return null;
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  const alt = s.anyOf ?? s.oneOf;
  if (alt?.length) return fill(db, cols, alt.find((a) => a.type !== "null") ?? alt[0], rfp_id, key);
  const type = Array.isArray(s.type) ? (s.type.find((t) => t !== "null") ?? s.type[0]) : s.type;
  switch (type) {
    case "object":
      return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(db, cols, v, rfp_id, k)]));
    case "array":
      return Array.from({ length: Math.max(1, s.minItems ?? 0) }, () => fill(db, cols, s.items, rfp_id, key.replace(/s$/, "")));
    case "string":
      if (s.format === "date") return "2026-10-20";
      if (s.format === "date-time") return "2026-10-20T12:00:00.000Z";
      return key.endsWith("_id") ? idFor(db, cols, key, rfp_id) : "Snapshot words.";
    case "integer":
    case "number":
      return Math.max(1, s.minimum ?? 1);
    case "boolean":
      return false;
    default:
      return null;
  }
}

/** Ids and hashes made at run time differ on every run; they become their order of first appearance. */
function stable(value: unknown): unknown {
  const seen = new Map<string, string>();
  const text = JSON.stringify(value, (_k, v: unknown) => (v instanceof Error ? `threw: ${v.message}` : v));
  return JSON.parse(
    (text ?? "null")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
        if (!seen.has(id)) seen.set(id, `<id ${seen.size + 1}>`);
        return seen.get(id) ?? id;
      })
      .replace(/\b[0-9a-f]{64}\b/g, "<hash>")
      // Version stamps hashed from rows that hold run-time ids, and review link tokens, which are random by design.
      .replace(/"[0-9a-f]{16}"/g, '"<stamp>"')
      .replace(/\/r\/[A-Za-z0-9_-]{43}/g, "/r/<token>"),
  ) as unknown;
}

function tableCounts(db: Db): Map<string, number> {
  const names = (db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' AND name NOT LIKE '__drizzle%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
  return new Map(names.map((n) => [n, (db.$client.prepare(`SELECT count(*) AS c FROM "${n}"`).get() as { c: number }).c]));
}

async function runOnce(def: ActionDef, rfp: AskRfp) {
  const db = copy();
  const rfp_id = fx.rfps[rfp];
  const cols = columns(db);
  const make = INPUTS[def.name];
  let input: unknown;
  try {
    input = make ? make(fx, rfp_id) : fill(db, cols, z.toJSONSchema(def.input as z.ZodType, { unrepresentable: "any", io: "input" }) as Json, rfp_id);
  } catch {
    input = { rfp_id };
  }
  let preview: unknown = null;
  if (def.preview) {
    const parsed = def.input.safeParse(input);
    try {
      preview = parsed.success ? await def.preview(parsed.data, { db, principal: atButton(), gateway }) : { invalid_input: true };
    } catch (e) {
      preview = { threw: e instanceof Error ? e.message : String(e) };
    }
  }
  const lastEvent = (db.$client.prepare("SELECT coalesce(max(sequence), 0) AS s FROM workflow_events").get() as { s: number }).s;
  const before = tableCounts(db);
  let result: unknown;
  try {
    result = await runAction(def, atButton(), input, { db, gateway });
  } catch (e) {
    result = { threw: e instanceof Error ? e.message : String(e) };
  }
  const events = db.$client
    .prepare("SELECT event_type, previous_state, new_state, actor_type, actor_id, rfp_id, reason, related_object_type, related_object_id, metadata FROM workflow_events WHERE sequence > ? ORDER BY sequence")
    .all(lastEvent);
  const after = tableCounts(db);
  const rows = Object.fromEntries([...after].filter(([n, c]) => before.get(n) !== c).map(([n, c]) => [n, c - (before.get(n) ?? 0)]));
  db.$client.close();
  const ok = (result as { ok?: unknown } | null)?.ok === true;
  return { ok, record: { rfp, input, preview, result, events, rows } };
}

/** Why an act's snapshot is a refusal: the model, the network or mail it may not reach here, or an input that did not fit. */
function refusalReason(result: unknown): string {
  const r = (result ?? {}) as { threw?: unknown; code?: unknown; message?: unknown };
  const said = typeof r.threw === "string" ? r.threw : typeof r.message === "string" ? r.message : "";
  if (/no model/.test(said)) return "model";
  if (/no network/.test(said)) return "network";
  if (/mail/i.test(said)) return "email";
  if (typeof r.threw === "string") return "threw";
  // invalid_input: the filled input did not fit the schema. Anything else: it fit, and the act refused what the first fixture row holds.
  return r.code === "invalid_input" ? "schema" : typeof r.code === "string" ? `domain (${r.code})` : "domain";
}

const defs = (Object.values(REGISTRY) as unknown as ActionDef[]).slice().sort((a, b) => a.name.localeCompare(b.name));

describe("behavior snapshot (D-617)", () => {
  it("every act: its input, preview, result, events and row counts", { timeout: 600_000 }, async () => {
    const out: Record<string, unknown> = {};
    for (const def of defs) {
      let last: Awaited<ReturnType<typeof runOnce>> | undefined;
      for (const rfp of RFP_ORDER) {
        last = await runOnce(def, rfp);
        if (last.ok) break;
      }
      out[def.name] = stable(last?.record);
    }
    // The acts this file proves only on their refusal path, with why: a later PR names the ones it touches (D-617).
    const refusalOnly = Object.fromEntries(
      Object.entries(out)
        .filter(([, r]) => (r as { result?: { ok?: unknown } }).result?.ok !== true)
        .map(([name, r]) => [name, refusalReason((r as { result?: unknown }).result)]),
    );
    const ran = defs.length - Object.keys(refusalOnly).length;
    await expect(JSON.stringify({ acts: defs.length, ran, refusal_only: refusalOnly, by_act: out }, null, 1) + "\n").toMatchFileSnapshot("./__behavior__/acts.json");
  });

  it("every Ask view: what it reads on each fixture RFP", { timeout: 300_000 }, async () => {
    const db = copy();
    const sa: Principal = { ...atButton(), via: "ask", correlation_id: "ask.snapshot" };
    const first = (sql: string): string => ((db.$client.prepare(sql).get() as { v?: string } | undefined)?.v ?? "none");
    const params: Record<string, string> = {
      id: first("SELECT content_item_id AS v FROM content_items ORDER BY rowid LIMIT 1"),
      other: first("SELECT content_item_id AS v FROM content_items ORDER BY rowid LIMIT 1 OFFSET 1"),
      import_id: first("SELECT document_import_id AS v FROM document_imports ORDER BY rowid LIMIT 1"),
      intake_event_id: first("SELECT intake_event_id AS v FROM intake_events ORDER BY rowid LIMIT 1"),
      person_id: fx.people.X.person_id,
      department_id: first("SELECT department_id AS v FROM departments ORDER BY rowid LIMIT 1"),
    };
    const out: Record<string, unknown> = {};
    for (const view of VIEWS.slice().sort((a, b) => a.route.localeCompare(b.route))) {
      const rfps = view.route.includes("[rfp_id]") ? RFP_ORDER : ([null] as const);
      for (const rfp of rfps) {
        const path = view.route.replace(/\[(\w+)\]/g, (_m, k: string) => (k === "rfp_id" && rfp ? fx.rfps[rfp] : (params[k] ?? "none")));
        let read: unknown;
        try {
          read = await readView(db, sa, path);
        } catch (e) {
          read = { threw: e instanceof Error ? e.message : String(e) };
        }
        // Help's release notes grow with nearly every UI PR: content, not behavior, so a refactor's snapshot leaves them out.
        if (read && typeof read === "object" && "data" in read && read.data && typeof read.data === "object" && "what_is_new" in read.data) read.data.what_is_new = "<release notes>";
        out[rfp ? `${view.route} (${rfp})` : view.route] = stable(read);
      }
    }
    db.$client.close();
    await expect(JSON.stringify(out, null, 1) + "\n").toMatchFileSnapshot("./__behavior__/views.json");
  });

  it("the bid pages' loaders: Requirements, Answers and Export on each fixture RFP", { timeout: 300_000 }, async () => {
    const db = copy();
    const viewer = { personId: fx.people.SA.person_id, actorId: fx.people.SA.actor_id };
    const out: Record<string, unknown> = {};
    for (const rfp of RFP_ORDER) {
      const rfp_id = fx.rfps[rfp];
      const read = async (make: () => unknown): Promise<unknown> => {
        try {
          return stable(await make());
        } catch (e) {
          return { threw: e instanceof Error ? e.message : String(e) };
        }
      };
      out[`requirements (${rfp})`] = await read(() => requirementsView(db, rfp_id));
      out[`drafting (${rfp})`] = await read(() => answersPage(db, rfp_id, viewer, {}, "all", ASK_FIXTURE_NOW));
      out[`export (${rfp})`] = await read(() => exportPage(db, rfp_id));
    }
    db.$client.close();
    await expect(JSON.stringify(out, null, 1) + "\n").toMatchFileSnapshot("./__behavior__/loaders.json");
  });
});
