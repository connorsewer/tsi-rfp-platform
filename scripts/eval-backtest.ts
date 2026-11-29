/**
 * D-512. `npx tsx scripts/eval-backtest.ts --db <copy.sqlite> --pieces <pieces.jsonl> [--from 2026-08-01] [--to YYYY-MM-DD]
 *          [--bids "a,b"] [--limit 20] [--free] [--cap 50] [--concurrency 3] [--out <dir>]`
 *
 * The Library backtest (lib/evals/backtest.ts). It copies the database it is given to a temporary file
 * and works only on the copy. Give it a copy of live made for this (no accounts, keys or RFPs in it).
 *
 * --free   no model calls: filters the pieces, takes the test bids' traces out, and writes for each
 *          question the Library entry closest to what TSI sent (free-pass.csv).
 * --cap    dollars the run may spend; it stops starting questions once spent reaches it.
 * Writes rows.jsonl, rows.csv and summary.json in --out (default ./backtest-out). Client text: keep
 * the output out of git.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? null : (args[i + 1] ?? "");
};
const has = (name: string) => args.includes(`--${name}`);

const csv = (rows: Array<Record<string, unknown>>) => {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    const t = Array.isArray(v) ? v.join("; ") : typeof v === "object" && v ? JSON.stringify(v) : String(v ?? "");
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [keys.join(","), ...rows.map((r) => keys.map((k) => cell(r[k])).join(","))].join("\r\n");
};

async function main() {
  const src = opt("db");
  const piecesFile = opt("pieces");
  if (!src || !piecesFile) throw new Error("--db and --pieces are required.");
  const out = opt("out") ?? "./backtest-out";
  fs.mkdirSync(out, { recursive: true });
  const copy = path.join(os.tmpdir(), `backtest-${Date.now()}.sqlite`);
  // A WAL database can hold committed pages in -wal that a file copy misses; SQLite's backup reads them.
  const Database = (await import("better-sqlite3")).default;
  const source = new Database(src, { readonly: true, fileMustExist: true });
  await source.backup(copy);
  source.close();
  // The app's gateway opens DATABASE_PATH: point it at the copy before anything opens a database.
  process.env.DATABASE_PATH = copy;

  const { getDb } = await import("@/lib/domain/db");
  const B = await import("@/lib/evals/backtest");
  const { WordingIndex } = await import("@/lib/library/shipped");
  const { proseText } = await import("@/lib/text/rich");
  const { RETIRED_TRUST } = await import("@/lib/domain/trust-sets");
  const S = await import("@/lib/domain/schema");
  const db = getDb();

  const from = opt("from") ?? "2026-08-01";
  const to = opt("to") ?? "9999";
  const only = opt("bids")?.split(",").map((s) => s.trim());
  const all = B.readPieces(piecesFile).filter((p) => p.shipped_on >= from && p.shipped_on <= to && (!only || only.includes(p.bid_key)));
  const tags = all.map((p) => B.tagPiece(p));
  const kept = all.filter((_, i) => tags[i] === "kept").slice(0, Number(opt("limit") ?? Infinity));
  const tally = tags.reduce<Record<string, number>>((m, t) => ((m[t] = (m[t] ?? 0) + 1), m), {});
  console.log(`Pieces from ${from}: ${all.length}; ${JSON.stringify(tally)}; scoring ${kept.length} from ${new Set(kept.map((p) => p.bid_key)).size} bids.`);

  const retired = B.removeLeaks(db, kept);
  const retiredCount = [...retired.values()].reduce((n, s) => n + s.size, 0);
  console.log(`Entries retired for their own bid's run: ${retiredCount} (${[...retired].map(([b, s]) => `${b}: ${s.size}`).join("; ") || "none"}).`);

  if (has("free")) {
    const index = new WordingIndex(
      db
        .select({ id: S.content_items.content_item_id, text: S.content_items.content_text_or_reference, trust: S.content_items.trust_status })
        .from(S.content_items)
        .all()
        .filter((i) => !(RETIRED_TRUST as readonly string[]).includes(i.trust))
        .map((i) => ({ content_item_id: i.id, text: proseText(i.text ?? "") })),
    );
    const rows = kept.map((p) => {
      const best = index.best(p.answer);
      const share = best?.share ?? 0;
      const own = !!best && !!retired.get(p.bid_key)?.has(best.content_item_id);
      const band = own ? "own bid" : share >= 0.8 ? "same" : share >= 0.3 ? "reworded" : "not in Library";
      return { bid_key: p.bid_key, sector: p.sector ?? "", shipped_on: p.shipped_on, question: p.question.slice(0, 300), closest_entry: best?.content_item_id ?? "", share: Math.round(share * 100) / 100, band };
    });
    fs.writeFileSync(path.join(out, "free-pass.csv"), "﻿" + csv(rows));
    const bands = rows.reduce<Record<string, number>>((m, r) => ((m[r.band] = (m[r.band] ?? 0) + 1), m), {});
    console.log(`Free pass: ${JSON.stringify(bands)}. Wrote ${path.join(out, "free-pass.csv")}.`);
    return;
  }

  const cap = Number(opt("cap") ?? "0");
  if (!cap) throw new Error("A paid run needs --cap <dollars>.");
  // The copy keeps the app's weekly spend ceilings, which would stop a long run part way: --cap is the limit here.
  process.env.OPENAI_SPEND_CEILING_USD ??= String(cap * 2);
  process.env.ANTHROPIC_SPEND_CEILING_USD ??= String(cap * 2);
  const { gateway } = await import("@/lib/ai-gateway");
  const notReady = B.meaningSearchReady(db, gateway);
  if (notReady) throw new Error(`The backtest drafts as live does, and the meaning search would not run: ${notReady}`);
  let spent = 0;
  const rows: Awaited<ReturnType<typeof B.backtestBid>> = [];
  const log = fs.createWriteStream(path.join(out, "rows.jsonl"), { flags: "a" });
  for (const bid of [...new Set(kept.map((p) => p.bid_key))]) {
    if (spent >= cap) break;
    const pieces = kept.filter((p) => p.bid_key === bid);
    console.log(`${bid}: ${pieces.length} questions`);
    const r = await B.backtestBid(db, gateway, pieces, retired.get(bid) ?? new Set(), {
      concurrency: Number(opt("concurrency") ?? "3"),
      notes: opt("notes") ?? undefined,
      stop: () => spent >= cap,
      onRow: (row) => {
        spent += row.cost_usd;
        log.write(JSON.stringify(row) + "\n");
        console.log(`  ${row.result}${row.reason !== "none" ? ` (${row.reason})` : ""} $${spent.toFixed(2)}`);
      },
    });
    rows.push(...r);
  }
  log.end();
  fs.writeFileSync(path.join(out, "rows.csv"), "﻿" + csv(rows.map((r) => ({ ...r, steps: `${r.steps.expand}/${r.steps.embed}/${r.steps.rerank}/${r.steps.draft}` }))));
  const summary = B.summarize(rows);
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (summary.leaks) console.error(`LEAK: ${summary.leaks} drafts cited an entry that repeats their own bid's sent answer.`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
