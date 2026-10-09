/**
 * `npx tsx scripts/eval-ask-rekey.ts`
 *
 * D-184. Moves each stored Ask step from its key before D-184 (the whole request, the manual's page
 * list included) to its key now (without the page list), with the page list's hash beside it. The
 * model's stored answers are copied as they are: nothing calls a model and nothing is spent.
 *
 * Every scenario is replayed through the steps found under their old keys, in a staging folder.
 * It refuses, and writes nothing to `evals/ask/replays/`, if any step isn't stored under its old
 * key or if any step's stored answer would change (two old steps landing on one new key with
 * different answers). A scenario stored as failing moves as it is, and fails as it did. Otherwise
 * the moved steps replace the old ones; steps no scenario read are left for `--prune`. Run
 * `npm run eval:ci` after it: it must score as it did before the move, or the scenarios are
 * re-recorded live instead.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { checkScenario } from "@/lib/ask/eval/checks";
import { NotStoredError, REPLAY_DIR, replayModel, slotted, stepKey, type StepScope } from "@/lib/ask/eval/replay";
import { runScenario } from "@/lib/ask/eval/run";
import { loadScenarios } from "@/lib/ask/eval/scenario";
import { sha256Hex } from "@/lib/text/hash";

/** A step's key before D-184, as `stepKey` made it then. */
function keyBeforeD184(params: LanguageModelV4CallOptions, scope: StepScope): string {
  const sent = slotted({ prompt: params.prompt, tools: params.tools ?? [], toolChoice: params.toolChoice ?? null, maxOutputTokens: params.maxOutputTokens ?? null, providerOptions: params.providerOptions ?? null, responseFormat: params.responseFormat });
  return sha256Hex(JSON.stringify({ scenario: scope.scenario ?? null, model: scope.model ?? null, sent })).slice(0, 32);
}

interface Stored {
  chunks?: unknown;
  answered?: unknown;
}

const answerHash = (s: Stored) => sha256Hex(JSON.stringify(s.chunks ?? s.answered ?? null));

async function main() {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "ask-rekey-"));
  const refusals: string[] = [];
  /** New key → the old key it came from and its answer's hash. */
  const moved = new Map<string, { from: string; answer: string }>();

  const rekeyed = (scope: StepScope): LanguageModelV4 => {
    const move = (params: LanguageModelV4CallOptions) => {
      const from = keyBeforeD184(params, scope);
      const file = path.join(REPLAY_DIR, `${from}.json`);
      if (!fs.existsSync(file)) return void refusals.push(`${scope.scenario}: a step isn't stored under its old key (${from}).`);
      const stored = JSON.parse(fs.readFileSync(file, "utf8")) as Stored;
      const { key, pages } = stepKey(params, scope);
      const answer = answerHash(stored);
      const already = moved.get(key);
      if (already && already.answer !== answer) return void refusals.push(`${scope.scenario}: ${already.from} and ${from} would share ${key} with different answers.`);
      moved.set(key, { from, answer });
      const body = stored.chunks ? { key, pages, chunks: stored.chunks } : { key, pages, answered: stored.answered };
      fs.writeFileSync(path.join(staging, `${key}.json`), `${JSON.stringify(body, null, 1)}\n`);
      if (answerHash(JSON.parse(fs.readFileSync(path.join(staging, `${key}.json`), "utf8")) as Stored) !== answer) refusals.push(`${scope.scenario}: ${from}'s answer changed in the move.`);
    };
    const served = replayModel(staging, {}, scope);
    return {
      ...served,
      doStream: async (p) => {
        move(p);
        return served.doStream(p);
      },
      doGenerate: async (p) => {
        move(p);
        return served.doGenerate(p);
      },
    };
  };

  const scenarios = loadScenarios();
  const failing: string[] = [];
  for (const s of scenarios) {
    const r = checkScenario(await runScenario(s, { kind: "model", model: ({ model_id }) => rekeyed({ scenario: s.id, model: model_id }) }));
    if (r.outcome === "not_stored") refusals.push(`${s.id}: not stored under its old keys.`);
    else if (r.outcome !== "pass") failing.push(s.id);
  }

  if (refusals.length) {
    for (const r of refusals) console.log(`refused  ${r}`);
    console.log(`Nothing was moved. Re-record live instead: npx tsx scripts/eval-ask.ts --live --cap 2`);
    process.exit(1);
  }
  for (const [key, { from }] of moved) {
    fs.copyFileSync(path.join(staging, `${key}.json`), path.join(REPLAY_DIR, `${key}.json`));
    if (from !== key && !moved.has(from)) fs.rmSync(path.join(REPLAY_DIR, `${from}.json`), { force: true });
  }
  fs.rmSync(staging, { recursive: true, force: true });
  if (failing.length) console.log(`Moved as stored, failing as they did: ${failing.join(", ")}.`);
  console.log(`Moved ${moved.size} stored steps of ${scenarios.length} scenarios to their D-184 keys, answers unchanged. Now run: npm run eval:ci`);
}

// The model library prints a step's error as it ends the turn; a step that isn't stored is refused above instead.
const logError = console.error;
console.error = (...args: unknown[]) => {
  if (!args.some((a) => a instanceof NotStoredError)) logError(...args);
};

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
