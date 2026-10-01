/**
 * `npx tsx scripts/eval-rerank.ts --cases eval-set.jsonl [--db data/rfp.sqlite] [--modes scale,answers,each] [--max 200] [--expand] [--rare] [--out report.json]`
 *
 * D-153. The real-question test (knowledge base plan steps 1 and 2). Each case is a question a buyer
 * asked in a shipped 2026 proposal, with the Library entries that carry what TSI actually sent
 * (`gold`, matched once by embeddings and a Jev equivalence read when the set was built; see
 * /mnt/project-files/kb-research/). Cases with no gold are gaps: the Library has no answer, and a
 * good reader scores every candidate low.
 *
 * It copies the database and works only on the copy. On the copy it embeds whatever has no current
 * vector (about $0.03 for the whole Library), pools candidates the way drafting does (words, meaning,
 * and with --expand the expanded words), then lets each rerank mode order the same pool and reports
 * where the first gold entry lands. Jev reads: one per case for `scale` and `answers`, one per
 * candidate for `each`. Gold is resolved by entry id, then by content hash, so a copy of the live
 * database works as long as the entries are the same text.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";

interface Case {
  id: string;
  buyer: string;
  entity: string;
  date: string | null;
  question: string;
  gold: Array<{ id: string; hash: string }>;
}

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const casesFile = opt("--cases");
  if (!casesFile) throw new Error("--cases <eval-set.jsonl> is required");
  const src = opt("--db") ?? process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  const copy = path.join(os.tmpdir(), `eval-rerank-${randomUUID()}.sqlite`);
  const from = new Database(src, { readonly: true, fileMustExist: true });
  await from.backup(copy);
  from.close();
  // The gateway logs every read to the database it opens: point it at the copy before it loads.
  process.env.DATABASE_PATH = copy;
  process.env.TYPESAFE_DAILY_CALL_LIMIT ??= "1000000";

  const { getDb } = await import("@/lib/domain/db");
  const { rawClient, reindexAll } = await import("@/lib/retrieve/fts");
  const { findCandidates, POOL_SIZE } = await import("@/lib/retrieve/candidates");
  const { rerankWithJudge, RERANK_MODES } = await import("@/lib/retrieve/rerank");
  const { gateway } = await import("@/lib/ai-gateway");
  const { embedder } = await import("@/lib/ai-gateway/embed");
  const { refreshEmbeddings, libraryMeaningSearch } = await import("@/lib/retrieve/embeddings");
  type Mode = (typeof RERANK_MODES)[number];

  const db = getDb();
  try {
    reindexAll(db);
    const client = rawClient(db);
    const byId = new Set((client.prepare("SELECT content_item_id AS id FROM content_items").all() as Array<{ id: string }>).map((r) => r.id));
    const byHash = new Map((client.prepare("SELECT content_item_id AS id, content_hash AS h FROM content_items").all() as Array<{ id: string; h: string }>).map((r) => [r.h, r.id]));
    const resolve = (g: { id: string; hash: string }) => (byId.has(g.id) ? g.id : byHash.get(g.hash) ?? null);

    const all = fs.readFileSync(casesFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Case);
    const order = (c: Case) => createHash("sha256").update(c.id).digest("hex");
    const resolved = all.map((c) => ({ ...c, goldIds: new Set(c.gold.map(resolve).filter((x): x is string => !!x)) })).sort((a, b) => order(a).localeCompare(order(b)));
    const max = Number(opt("--max") ?? 200);
    const withGold = resolved.filter((c) => c.goldIds.size > 0).slice(0, max);
    const gaps = resolved.filter((c) => c.goldIds.size === 0).slice(0, Math.ceil(max / 4));
    const cases = [...withGold, ...gaps];
    const modes = (opt("--modes") ?? RERANK_MODES.join(",")).split(",").filter((m): m is Mode => (RERANK_MODES as readonly string[]).includes(m));
    console.log(`${all.length} cases in the set; testing ${withGold.length} with a known answer and ${gaps.length} gaps, modes ${modes.join(", ")}.`);

    const r = await refreshEmbeddings(db, embedder, { correlation_id: "eval-rerank" });
    console.log(`Embedded ${r.embedded} entries on the copy.`);
    const meaning = libraryMeaningSearch(db, embedder);

    type Row = { id: string; gold: boolean; pool_rank: number | null; base_pool_rank: number | null; ranks: Record<string, number | null>; top_score: Record<string, number | null>; top_id: Record<string, string | null> };
    const rows: Row[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < cases.length) {
          const c = cases[next++];
          const correlation_id = `eval-rerank-${c.id}`;
          const find = (rare: boolean) =>
            findCandidates(
              db,
              { gateway: args.includes("--expand") ? gateway : undefined, meaning },
              { question: c.question, filters: { usableOnly: true }, rfp_id: null, correlation_id, expand: args.includes("--expand"), rare },
            );
          const base = await find(false);
          // --rare: the modes read the pool with the rare-term search in it; the base pool's reach is still reported.
          const pool = args.includes("--rare") ? await find(true) : base;
          const firstGold = (ids: string[]) => {
            const i = ids.findIndex((id) => c.goldIds.has(id));
            return i < 0 ? null : i + 1;
          };
          const row: Row = { id: c.id, gold: c.goldIds.size > 0, pool_rank: firstGold(pool.map((h) => h.content_item_id)), base_pool_rank: firstGold(base.map((h) => h.content_item_id)), ranks: {}, top_score: {}, top_id: { pool: pool[0]?.content_item_id ?? null } };
          for (const mode of modes) {
            const ranked = await rerankWithJudge(gateway, c.question, pool, { rfp_id: null, correlation_id, db, topN: POOL_SIZE, mode });
            row.ranks[mode] = firstGold(ranked.map((h) => h.content_item_id));
            row.top_score[mode] = ranked[0]?.score ?? null;
            row.top_id[mode] = ranked[0]?.content_item_id ?? null;
          }
          rows.push(row);
          if (rows.length % 20 === 0) console.log(`${rows.length} of ${cases.length}`);
        }
      }),
    );

    const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "-");
    const known = rows.filter((x) => x.gold);
    const inPool = known.filter((x) => x.pool_rank !== null);
    const table: Record<string, Record<string, string>> = {};
    const line = (rank: (x: Row) => number | null, top: (x: Row) => number | null) => {
      const ranks = known.map(rank);
      const at = (k: number) => pct(ranks.filter((v) => v !== null && v <= k).length, known.length);
      const mrr = ranks.reduce<number>((s, v) => s + (v ? 1 / v : 0), 0) / (known.length || 1);
      const gapRows = rows.filter((x) => !x.gold);
      return {
        "top 1": at(1),
        "top 3": at(3),
        "top 5": at(5),
        MRR: mrr.toFixed(3),
        "sure on a gap (top ≥ 4)": pct(gapRows.filter((x) => (top(x) ?? 0) >= 4).length, gapRows.length),
        "sure when right (top ≥ 4)": pct(known.filter((x) => rank(x) === 1 && (top(x) ?? 0) >= 4).length, known.filter((x) => rank(x) === 1).length),
      };
    };
    if (args.includes("--rare")) table["pool order, no rare terms"] = line((x) => x.base_pool_rank, () => null);
    table["pool order (no Jev)"] = line((x) => x.pool_rank, () => null);
    for (const m of modes) table[m] = line((x) => x.ranks[m], (x) => x.top_score[m]);
    console.log(`\nGold entry found anywhere in the pool of ${POOL_SIZE}: ${pct(inPool.length, known.length)} of ${known.length}${args.includes("--rare") ? ` (without the rare-term search: ${pct(known.filter((x) => x.base_pool_rank !== null).length, known.length)})` : ""}.`);
    console.table(table);
    const jev = client.prepare(`SELECT count(*) AS n FROM ai_runs WHERE correlation_id LIKE 'eval-rerank-%' AND judge_adapter = 'typesafe'`).get() as { n: number } | undefined;
    console.log(`Jev reads on the copy: ${jev?.n ?? "?"}.`);
    const out = opt("--out");
    if (out) {
      fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), cases: cases.length, table, rows }, null, 1));
      console.log(`Report with every case: ${out}`);
    }
  } finally {
    fs.rmSync(copy, { force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
