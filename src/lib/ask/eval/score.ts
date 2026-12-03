import { checkScenario, type ScenarioResult } from "./checks";
import { runScenario, type RunMode, type ScenarioRun } from "./run";
import type { Scenario } from "./scenario";

/** What a run leaves once it is scored: everything but the database, which is closed. */
export type ScoredRun = Omit<ScenarioRun, "db">;

/**
 * One scenario run and checked, for a script that scores many in a row (eval:ci, eval-ask). The run's
 * database is closed as soon as the checks have read it, whether they pass, fail or throw. SQLite keeps an
 * in-memory database outside the JavaScript heap, so the garbage collector frees an unclosed one late: on
 * 12-03 eval:ci held all 424 scenarios' databases, about 27 MB each, reached 9.8 GB and lost its 16 GB runner.
 */
export async function scoreScenario(scenario: Scenario, mode: RunMode, env: Readonly<Record<string, string>> = {}): Promise<{ result: ScenarioResult; run: ScoredRun }> {
  const { db, ...run } = await runScenario(scenario, mode, env);
  try {
    return { result: checkScenario({ ...run, db }), run };
  } finally {
    db.$client.close();
  }
}
