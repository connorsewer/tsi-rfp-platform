import type { Db } from "@/lib/domain/db";


export type Json = { type?: string | string[]; properties?: Record<string, Json>; enum?: unknown[]; const?: unknown; anyOf?: Json[]; oneOf?: Json[]; items?: Json; minItems?: number; minimum?: number; format?: string };

type Col = { table: string; pk: boolean; hasRfp: boolean };

/** Where each column lives: tables whose primary key it is come first. */
export function columns(db: Db): Map<string, Col[]> {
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

function idFor(db: Db, cols: Map<string, Col[]>, key: string, rfp_id: string, person_id: string): string {
  if (key === "rfp_id") return rfp_id;
  if (PERSON_KEYS.has(key)) return person_id;
  for (const c of cols.get(key) ?? []) {
    const where = c.hasRfp ? ` WHERE rfp_id = ?` : "";
    const row = db.$client.prepare(`SELECT "${key}" AS v FROM "${c.table}"${where} ORDER BY rowid LIMIT 1`).get(...(c.hasRfp ? [rfp_id] : [])) as { v: unknown } | undefined;
    if (typeof row?.v === "string") return row.v;
  }
  return "not-there";
}

export function fill(db: Db, cols: Map<string, Col[]>, s: Json | undefined, rfp_id: string, person_id: string, key = ""): unknown {
  if (!s) return null;
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  const alt = s.anyOf ?? s.oneOf;
  if (alt?.length) return fill(db, cols, alt.find((a) => a.type !== "null") ?? alt[0], rfp_id, person_id, key);
  const type = Array.isArray(s.type) ? (s.type.find((t) => t !== "null") ?? s.type[0]) : s.type;
  switch (type) {
    case "object":
      return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(db, cols, v, rfp_id, person_id, k)]));
    case "array":
      return Array.from({ length: Math.max(1, s.minItems ?? 0) }, () => fill(db, cols, s.items, rfp_id, person_id, key.replace(/s$/, "")));
    case "string":
      if (s.format === "date") return "2026-10-20";
      if (s.format === "date-time") return "2026-10-20T12:00:00.000Z";
      return key.endsWith("_id") ? idFor(db, cols, key, rfp_id, person_id) : "Snapshot words.";
    case "integer":
    case "number":
      return Math.max(1, s.minimum ?? 1);
    case "boolean":
      return false;
    default:
      return null;
  }
}

