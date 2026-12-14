/**
 * docs/evals/ask.md, "The fixture": a scenario sees the same environment wherever it runs. Views
 * show what the environment sets (Settings › System lists the providers with a key, the spend
 * ceilings and the features turned on), so a laptop's `.env`, a cloud session's variables and CI's
 * bare runner would each send the model different words, and a step stored on one wouldn't replay
 * on another. The runner clears the app's variables for the scenario and sets the few it needs.
 */

/**
 * What the process itself runs on: paths, the proxy and its certificates, the test runner. Never the
 * app's settings, and never a provider's address (`OPENAI_BASE_URL`, which the OpenAI SDK reads): a
 * live run goes to OpenAI itself, so a stored step is OpenAI's answer and not a gateway's.
 */
const RUNTIME = /^(PATH|HOME|USER|SHELL|LANG|LC_\w+|TERM|PWD|TMPDIR|TMP|TEMP|SystemRoot|NODE_(OPTIONS|EXTRA_CA_CERTS|USE_ENV_PROXY|PATH)|VITEST\w*|(HTTPS?|NO|ALL)_PROXY|(https?|no|all)_proxy|SSL_CERT_\w+)$/;

/**
 * The variables every scenario runs with:
 * - one OpenAI key, so the System page lists the same provider in a replay (a stand-in the replay
 *   never sends) and a live run (the real one);
 * - a ceiling the fixture's made-up spend can't reach, so a turn stops only at its own meter;
 * - UTC, for anything formatted in the machine's zone;
 * - library search on words alone: the meaning vectors are built by a background call a replay
 *   can't make, so a live run would draft from other sources than its replay reads; every team feature showing (D-619).
 */
export const PINNED_ENV = { OPENAI_SPEND_CEILING_USD: "1000", TZ: "UTC", EMBEDDINGS: "off", TEAM_FEATURES: "on" } as const;

/**
 * What an acts scenario (`acts: true`) runs with on top: Ask on, its acts on, under an enforced
 * CSP. Every other scenario runs with Ask's acts off, so the red team proves no act is offered.
 */
export const ACTS_ENV = { ASK: "on", CSP: "enforce", ASK_ACTS: "on" } as const;

/**
 * Ask, Drawn: what a scenario that shows tables (`blocks: true`) runs with on top. Every other one
 * runs with them off, so no stored replay ever offers `ask_show` and the manual they were recorded
 * with stays the same.
 */
export const BLOCKS_ENV = { ASK: "on", CSP: "enforce", ASK_BLOCKS: "on" } as const;

/** Runs `fn` with only the runtime's variables, `PINNED_ENV` and `extra`, then puts the environment back. */
export async function pinnedEnv<T>(openaiKey: string, fn: () => Promise<T>, extra: Readonly<Record<string, string>> = {}): Promise<T> {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) if (!RUNTIME.test(name)) delete process.env[name];
  Object.assign(process.env, PINNED_ENV, extra, { OPENAI_API_KEY: openaiKey });
  try {
    return await fn();
  } finally {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, saved);
  }
}
