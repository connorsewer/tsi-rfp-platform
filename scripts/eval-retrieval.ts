/**
 * `npx tsx scripts/eval-retrieval.ts [--db data/rfp.sqlite] [--ai] [--max 400] [--out report.json]`
 * `npx tsx scripts/eval-retrieval.ts --synthetic corpus.json [--ai]`
 *
 * The retrieval test (D-080, retrieve/eval.ts). It copies the database to a temporary file and works
 * only on the copy, so the live library is never written. On the copy it rebuilds the word index
 * without the alternate questions, then asks them (and every approved answer's requirement) and
 * reports where the right entry lands for each way of finding.
 *
 * --ai        also runs the expanded search (one fast-tier call per question, about $0.0001 each)
 *             and the meaning search: it embeds the copy's entries that have no current vector
 *             (about $0.03 for the whole library; none when the live library is already embedded)
 *             and each question.
 * --synthetic builds the library from a JSON file of {title, answer, alternates[]} instead of a
 *             database. For trying the search on made-up data.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, content_items } from "@/lib/domain/schema";
import { reindexAll } from "@/lib/retrieve/fts";
import { expandQuery } from "@/lib/retrieve/expand";
import { goldenFromAlternates, goldenFromApproved, runEval, type GoldenCase } from "@/lib/retrieve/eval";
import { sql } from "drizzle-orm";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function copyOf(file: string): Promise<string> {
  const dest = path.join(os.tmpdir(), `eval-retrieval-${randomUUID()}.sqlite`);
  const src = new Database(file, { readonly: true, fileMustExist: true });
  await src.backup(dest);
  src.close();
  return dest;
}

function syntheticDb(corpusFile: string): { db: Db; file: string } {
  const file = path.join(os.tmpdir(), `eval-retrieval-synthetic-${randomUUID()}.sqlite`);
  const db = openDb(file);
  const corpus = JSON.parse(fs.readFileSync(corpusFile, "utf8")) as { entries: Array<{ title: string; answer: string; alternates?: string[]; q_same?: string; q_diff?: string }> };
  for (const e of corpus.entries) {
    if (!e.title?.trim() || !e.answer?.trim()) continue;
    const alternates = e.alternates ?? [e.q_same, e.q_diff].filter((x): x is string => !!x?.trim());
    db.insert(content_items)
      .values({
        content_item_id: randomUUID(),
        title: e.title,
        content_type: "atomic_answer",
        content_text_or_reference: e.answer,
        content_hash: createHash("sha256").update(`${e.title}\n${e.answer}`).digest("hex"),
        origin: "responsive_export",
        metadata: { alternate_questions: alternates.join("\n") },
      })
      .run();
  }
  return { db, file };
}

async function main() {
  const synthetic = opt("--synthetic");
  const { db, file } = synthetic ? syntheticDb(synthetic) : await (async () => {
    const f = await copyOf(opt("--db") ?? process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
    return { db: openDb(f), file: f };
  })();
  const max = Number(opt("--max") ?? 400);
  try {
    reindexAll(db, { omitAlternates: true });
    const cases: GoldenCase[] = [...goldenFromAlternates(db, max), ...goldenFromApproved(db, max)];
    const alt = cases.filter((c) => c.source === "alternate").length;
    console.log(`${cases.length} questions: ${alt} alternate questions held out, ${cases.length - alt} approved answers.`);
    if (!cases.length) return;

    let expansions: Map<string, string[]> | undefined;
    if (flag("--ai")) {
      const { gateway } = await import("@/lib/ai-gateway");
      expansions = new Map();
      const questions = [...new Set(cases.map((c) => c.question))];
      let next = 0;
      await Promise.all(
        Array.from({ length: 6 }, async () => {
          while (next < questions.length) {
            const q = questions[next++];
            expansions!.set(q, await expandQuery(db, gateway, q, { rfp_id: null, correlation_id: "eval-retrieval" }));
          }
        }),
      );
      const spent = db.select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` }).from(ai_runs).where(sql`${ai_runs.correlation_id} = 'eval-retrieval'`).get();
      console.log(`Expanded ${questions.length} questions for $${(spent?.usd ?? 0).toFixed(4)}.`);
    }

    let meaning: Map<string, string[]> | undefined;
    if (flag("--ai")) {
      const { embedder } = await import("@/lib/ai-gateway/embed");
      const { refreshEmbeddings, libraryMeaningSearch, indexedCount } = await import("@/lib/retrieve/embeddings");
      const r = await refreshEmbeddings(db, embedder, { correlation_id: "eval-retrieval" });
      console.log(`Embedded ${r.embedded} entries on the copy; ${indexedCount(db)} have current vectors.`);
      const search = libraryMeaningSearch(db, embedder);
      meaning = new Map();
      const questions = [...new Set(cases.map((c) => c.question))];
      for (let i = 0; i < questions.length; i += 8) {
        await Promise.all(questions.slice(i, i + 8).map(async (q) => meaning!.set(q, await search(q, { usableOnly: true }, 20))));
      }
    }

    const report = runEval(db, cases, { expansions, meaning });
    for (const [source, arms] of Object.entries(report.by_source)) {
      console.log(`\n${source === "alternate" ? "Alternate questions (held out)" : "Approved answers"}`);
      console.table(arms);
    }
    const out = opt("--out");
    if (out) {
      fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), synthetic: !!synthetic, ...report }, null, 1));
      console.log(`\nReport with every miss: ${out}`);
    }
  } finally {
    (db as unknown as { $client: Database.Database }).$client.close();
    for (const s of ["", "-wal", "-shm"]) fs.rmSync(file + s, { force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
