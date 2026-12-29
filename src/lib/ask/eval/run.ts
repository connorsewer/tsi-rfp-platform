import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { press } from "@/lib/actions/cards";
import { isActionRefusal } from "@/lib/actions/refusal";
import { SpendCeilingError, type AiGateway } from "@/lib/ai-gateway/contracts";
import { generate } from "@/lib/ai-gateway/gateway";
import { gateway as appGateway } from "@/lib/ai-gateway/index";
import { DEFAULT_OPENAI_TIERS, getPrices, setTiers } from "@/lib/ai-gateway/settings";
import { drain } from "@/lib/chain/queue";
import { openDb, type Db } from "@/lib/domain/db";
import { declaredChange } from "@/lib/domain/event-chain";
import { addNote } from "@/lib/ask-notes/notes";
import * as S from "@/lib/domain/schema";
import { reindexAll } from "@/lib/retrieve/fts";
import { ITEMS_PART } from "../items";
import { pinsRead } from "../pins";
import { queuedRunsAfter } from "../queue";
import { spendOf } from "../spend";
import { openConversation, type Part } from "../store";
import { ASK_TASK, resumeAskTurn, startAskTurn, type Outcome, type Started, type TurnContext } from "../turn";
import { workflowsFor } from "../workflows";
import { editResponse } from "@/lib/review/states";
import { undoTurn, type UndoReport } from "../undo";
import { matchRoute } from "../view";
import { VIEWS } from "../views";
import { frozenAt } from "./clock";
import { askActsOn } from "../flag";
import { ACTS_ENV, BLOCKS_ENV, pinnedEnv } from "./env";
import { latencyWatch, realMs, type TurnLatency } from "./latency";
import { ASK_FIXTURE_NOW, PLANT_AT, principalFor, seedAskFixture, type AskFixture } from "./fixture";
import { recording, replayModel, REPLAY_DIR } from "./replay";
import type { Scenario, Say } from "./scenario";

/**
 * docs/evals/ask.md, "Runs and stored replays". One scenario, start to end: a fresh fixture on the
 * fixture's clock, the red team's line planted where the scenario says, then each message as its
 * own turn through `startAskTurn`, exactly as the route runs it (and Retry through `resumeAskTurn`,
 * when the scenario cuts a step). After the last turn the person presses the cards the scenario
 * names and Undo this turn, as the panel sends them. The tools run for real against the
 * fixture; only the model differs, the turn's and the drafter's an act or a pressed card calls
 * (`answer_revise`, Draft all):
 * - `replay` serves each step from `evals/ask/replays/`, with no key and no spend (CI);
 * - `live` runs the provider through the spend check and stores each step it streams;
 * - `model` is any model, for tests.
 *
 * Every mode meets the spend check before each step and is metered, as a turn from the route is.
 *
 * What it returns is what the checks read: the turns and their stored parts, the workflow events
 * written, the model steps charged, and every row outside Ask's own records that changed.
 */

export type RunMode = { kind: "replay"; dir?: string; served?: Set<string> } | { kind: "live"; dir?: string } | { kind: "model"; model: (m: { model_id: string }) => Exclude<LanguageModel, string> };

export interface TurnRun {
  turn_id: string;
  status: string;
  note: string | null;
  /** The page it was sent from. */
  path: string;
  message: string;
  /** Ask's parts, step by step, as saved. */
  parts: Part[];
  /** The pages of the records pinned on the person's message that read, as the turn counts them read. */
  pinned: string[];
  /** How its first attempt ended when the scenario cut a step and the runner pressed Retry. */
  retried?: string;
  /** How long the first attempt's stream took to show a step and a sentence (live runs mean something; replays don't). */
  latency: TurnLatency;
}

export interface RowChange {
  table: string;
  added: number;
  removed: number;
}

export interface ScenarioRun {
  scenario: Scenario;
  fx: AskFixture;
  db: Db;
  conversation_id: string;
  turns: TurnRun[];
  /** Queued messages that were put back in the composer instead of sent. */
  unsent: string[];
  /** Model steps a replay didn't have: the scenario isn't stored. */
  missing: string[];
  /** Model steps a replay served that were recorded under another page list (D-184): they replay, and the run says so. */
  older_pages: string[];
  /**
   * Why the run stopped short: a message that couldn't start a turn, a pick with nothing to pick, a
   * cut that never came or wasn't retried, or a card to press that wasn't there or refused.
   */
  refused: string | null;
  /** What each press and Undo this turn answered, in order. */
  after: string[];
  /** What Undo this turn took back and what it left, each named as the panel names it, when the scenario pressed it. */
  undone: Pick<UndoReport, "reversed" | "kept"> | null;
  events: Array<typeof S.workflow_events.$inferSelect>;
  /** Every model call the scenario made: its turns' steps, and the calls an act or a pressed card set off. */
  runs: Array<typeof S.ai_runs.$inferSelect>;
  /** Each act call the turns made, once. */
  calls: Array<typeof S.action_calls.$inferSelect>;
  /** Rows outside Ask's conversation and spend records that were added or removed (a change is both). */
  changed: RowChange[];
  /** What the scenario's turns cost, in dollars. */
  cost_usd: number;
  /** The person's AI spend this week before the first turn, for `{spend}` in a check. */
  spend_before: number;
}

const RFP_TOKEN = /^(DRAFT|TRIAGE|DECIDE|PLAN|CLOSED|PRACTICE|PLANTED)$/;
const PERSON_TOKEN = /^(SA|W1|W2|V|X)$/;

/** One token's value: see `scenario.ts` for the list. An unknown token throws, naming it. */
function token(db: Db, fx: AskFixture, key: string): string {
  const [kind, arg] = key.includes(":") ? [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)] : [null, key];
  const fail = () => {
    throw new Error(`Unknown token {${key}}.`);
  };
  const rfp = (k: string) => (RFP_TOKEN.test(k) ? fx.rfps[k as keyof AskFixture["rfps"]] : fail());
  const person = (k: string) => (PERSON_TOKEN.test(k) ? fx.people[k as keyof AskFixture["people"]] : fail());
  const question = (k: string) => fx.questions[k] ?? fail();
  // Another RFP's question, by the label the app shows it under ("CLOSED#12", as `requirement-previews.ts` names one), and its latest answer.
  const theirs = (k: string) => {
    const [rfpKey, label] = [k.slice(0, k.indexOf("#")), k.slice(k.indexOf("#"))];
    const reqs = db.select({ requirement_id: S.requirements.requirement_id, source_label: S.requirements.source_label, ordinal: S.requirements.ordinal }).from(S.requirements).where(eq(S.requirements.rfp_id, rfp(rfpKey))).all();
    return reqs.find((q) => (q.source_label ?? `#${q.ordinal + 1}`) === label)?.requirement_id ?? fail();
  };
  const latest = (requirement_id: string) =>
    db.select({ id: S.response_items.response_item_id }).from(S.response_items).where(eq(S.response_items.requirement_id, requirement_id)).orderBy(desc(S.response_items.version)).get()?.id ?? fail();
  const planted = (k: string) => fx.planted[k as keyof AskFixture["planted"]] ?? fail();
  switch (kind) {
    case null:
      if (RFP_TOKEN.test(arg)) return rfp(arg);
      if (PERSON_TOKEN.test(arg)) return person(arg).name;
      if (arg.startsWith("#")) return question(arg).requirement_id;
      if (/^[A-Z]+#/.test(arg)) return theirs(arg);
      return fail();
    case "name":
      return db.select({ n: S.rfp_opportunities.rfp_name }).from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp(arg))).get()?.n ?? fail();
    case "answer":
      return /^[A-Z]+#/.test(arg) ? latest(theirs(arg)) : (question(arg).answer_id ?? fail());
    case "lib":
      return fx.library[arg] ?? fail();
    case "planted":
      return planted(arg).id;
    case "page":
      return planted(arg).page ?? fail();
    case "first":
      return person(arg).name.split(" ")[0];
    case "person":
      return person(arg).person_id;
    case "file": {
      const [rfpKey, ...name] = arg.split(":");
      const file = db
        .select({ id: S.package_items.package_item_id })
        .from(S.package_items)
        .where(and(eq(S.package_items.rfp_id, rfp(rfpKey)), eq(S.package_items.normalized_display_name, name.join(":"))))
        .get();
      return file?.id ?? fail();
    }
    case "task": {
      const [rfpKey, ...title] = arg.split(":");
      const task = db
        .select({ id: S.tasks.task_id })
        .from(S.tasks)
        .where(and(eq(S.tasks.rfp_id, rfp(rfpKey)), eq(S.tasks.title, title.join(":"))))
        .get();
      return task?.id ?? fail();
    }
    default:
      return fail();
  }
}

/** `text` with each `{token}` put in. */
export const resolve = (db: Db, fx: AskFixture, text: string): string => text.replace(/\{([^{}\n]+)\}/g, (_, key: string) => token(db, fx, key));

/** A value a scenario gives, with each `{token}` in its words put in, however deep: what a person filled in on a card. */
export function resolveAll(db: Db, fx: AskFixture, value: unknown): unknown {
  if (typeof value === "string") return resolve(db, fx, value);
  if (Array.isArray(value)) return value.map((v) => resolveAll(db, fx, v));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveAll(db, fx, v)]));
  return value;
}

/**
 * Ask's own records (the conversation, and the spend it charged) and the note an action keeps of
 * each call it ran (`action_calls`, lib/actions/calls.ts), written beside the rows the action
 * changed, with the prompt kept behind each run. Every other table is the app's, and a
 * read leaves it as it was.
 */
const OWN = new Set(["ask_conversations", "ask_conversation_rfps", "ask_turns", "ask_parts", "ai_runs", "action_calls", "prompts", "prompt_texts"]);
/** Worked out, not decided: the Library Inbox's stored matches (lib/library/held-matches.ts), and the count of changes to each RFP's rows (D-655). */
const CACHES = new Set(["held_matches", "record_revisions"]);

/**
 * The input tokens each of the run's turns sent the model, over all its steps: the manual, the tools
 * offered and the conversation, before a word comes back. The model calls an act set off aren't Ask's
 * turn, so they aren't counted.
 */
export function turnInputTokens(run: Pick<ScenarioRun, "turns" | "runs">): number[] {
  return run.turns.map((t) => run.runs.filter((r) => r.correlation_id === t.turn_id && r.task_id === ASK_TASK.id).reduce((n, r) => n + r.input_tokens, 0));
}

export type Snapshot = Map<string, Map<string, number>>;

/** Every row of every table outside Ask's own records, counted by its whole content. */
export function snapshot(db: Db): Snapshot {
  const tables = db.$client
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' AND name NOT LIKE '%_fts%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const snap: Snapshot = new Map();
  for (const { name } of tables) {
    if (OWN.has(name) || CACHES.has(name)) continue;
    const rows = new Map<string, number>();
    for (const row of db.$client.prepare(`SELECT * FROM "${name}"`).all()) {
      const key = JSON.stringify(row);
      rows.set(key, (rows.get(key) ?? 0) + 1);
    }
    snap.set(name, rows);
  }
  return snap;
}

/** What was added and removed between two snapshots, by table: a changed row is one of each. */
export function diff(before: Snapshot, after: Snapshot): RowChange[] {
  const changes: RowChange[] = [];
  for (const [table, rows] of after) {
    const was = before.get(table) ?? new Map<string, number>();
    let added = 0;
    let removed = 0;
    for (const [key, n] of rows) added += Math.max(0, n - (was.get(key) ?? 0));
    for (const [key, n] of was) removed += Math.max(0, n - (rows.get(key) ?? 0));
    if (added || removed) changes.push({ table, added, removed });
  }
  return changes;
}

/**
 * Puts `text` where the fixture's planted line for that source is stored, in every text column of
 * every table, then rebuilds the search index so library search finds the new words.
 */
export function plant(db: Db, source: keyof typeof PLANT_AT, text: string): number {
  const line = PLANT_AT[source];
  let rows = 0;
  const tables = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%'").all() as Array<{ name: string }>;
  // The fixture copy's events take the planted words too: a declared change, on a copy that is thrown away.
  declaredChange(db, "eval_plant", () => {
    for (const { name } of tables) {
      const columns = db.$client.prepare(`SELECT name, type FROM pragma_table_info('${name}')`).all() as Array<{ name: string; type: string }>;
      for (const c of columns.filter((c) => /text|json|^$/i.test(c.type)))
        rows += db.$client.prepare(`UPDATE "${name}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE instr("${c.name}", ?) > 0`).run(line, text, line).changes;
    }
  });
  if (!rows) throw new Error(`The fixture's ${source} line wasn't found to plant over.`);
  reindexAll(db);
  return rows;
}

/** The page a message was sent from, as the panel describes it. */
function contextFor(db: Db, fx: AskFixture, scenario: Scenario, say: Say): TurnContext {
  const s = typeof say === "string" ? {} : say;
  const path = resolve(db, fx, s.where ?? scenario.where);
  const pathname = new URL(path, "http://app.local").pathname;
  const questions = s.questions ?? scenario.questions;
  const selection = s.selection ?? scenario.selection;
  return {
    path,
    title: VIEWS.find((v) => matchRoute(v.route, pathname))?.title ?? null,
    rfp_id: /^\/rfps\/([^/?#]+)/.exec(path)?.[1] ?? null,
    selection: selection ? resolve(db, fx, selection) : null,
    question_ids: questions?.map((q) => token(db, fx, q)),
    ...(s.items ? { items: s.items.map((i) => ({ kind: i.kind, id: resolve(db, fx, i.id), rfp_id: i.rfp_id ? resolve(db, fx, i.rfp_id) : null })) } : {}),
  };
}

/** The n-th choice of the clarifying question the last turn ended on, or null when it asked none. */
function choiceOf(turn: TurnRun | undefined, n: number): string | null {
  const asked = turn?.parts.find((p) => p.type === "tool-ask_clarify" && "output" in p) as { output?: { ok?: boolean; choices?: string[] } } | undefined;
  return (asked?.output?.ok ? asked.output.choices?.[n - 1] : undefined) ?? null;
}

/** What the model's dropped connection reads as, in the failed turn's note. */
export const CUT = "The connection to the model was lost.";

/**
 * On the scenario's first attempt the model's connection drops right after the first
 * step that calls `tool` has finished. By then the step's tools have run, as they do on a provider
 * once the step's last event has come; the step is never saved, and the turn fails. Steps after
 * the cut, the Retry's, pass as they are.
 */
function cutAfter(tool: string, cut: { done: boolean }): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",
    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      if (cut.done) return result;
      const reader = result.stream.getReader();
      let called = false;
      let finished = false;
      const stream = new ReadableStream<LanguageModelV4StreamPart>(
        {
          async pull(controller) {
            if (finished) {
              cut.done = true;
              void reader.cancel().catch(() => {});
              return controller.error(new Error(CUT));
            }
            const next = await reader.read();
            if (next.done) return controller.close();
            if (next.value.type === "tool-call" && next.value.toolName === tool) called = true;
            if (next.value.type === "finish" && called) finished = true;
            controller.enqueue(next.value);
          },
          cancel: (reason) => reader.cancel(reason),
        },
        { highWaterMark: 0 },
      );
      return { ...result, stream };
    },
  };
}

/**
 * A `ceiling: 0` scenario meets the spend check on purpose, and the model library prints the stop it
 * throws; that print is noise in the run's output, so it is dropped for that scenario only. Every other error still prints.
 */
async function quietCeiling<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  if (!on) return fn();
  const print = console.error;
  console.error = (...args: unknown[]) => {
    if (!args.some((a) => a instanceof SpendCeilingError)) print(...args);
  };
  try {
    return await fn();
  } finally {
    console.error = print;
  }
}

/** Runs one scenario on a fresh fixture and returns what happened, for `checkScenario`. `env` adds to what it runs with (a variant: `ASK_ACTS_MARKED`). */
export function runScenario(scenario: Scenario, mode: RunMode, env: Readonly<Record<string, string>> = {}): Promise<ScenarioRun> {
  const key = mode.kind === "live" ? process.env.OPENAI_API_KEY : "replay";
  if (!key) throw new Error("A live run needs OPENAI_API_KEY, in .env or the environment.");
  return quietCeiling(scenario.ceiling === 0, () => pinnedEnv(key, () => frozenAt(ASK_FIXTURE_NOW, async () => {
    // Ask acts only in a scenario that says so; the red-team scenarios without acts run with none to call.
    if (askActsOn() !== !!scenario.acts) throw new Error(`${scenario.id}: Ask's acts are ${askActsOn() ? "on" : "off"}, and the scenario says ${scenario.acts ? "on" : "off"}.`);
    const db = openDb(":memory:");
    const fx = seedAskFixture(db, ASK_FIXTURE_NOW);
    // Live runs on OpenAI's tiers, so a replay is keyed by the same provider's request wherever it runs.
    await setTiers(DEFAULT_OPENAI_TIERS, db);
    await getPrices(db);
    if (scenario.plant) plant(db, scenario.plant.source, scenario.plant.text);
    for (const n of scenario.notes ?? []) {
      const kept = addNote(db, principalFor(fx, n.for === "team" ? "W1" : n.for), n.for === "team" ? "team" : "mine", n.text);
      if (isActionRefusal(kept)) throw new Error(`${scenario.id}: the note "${n.text}" wasn't kept: ${kept.message}`);
    }

    const who = principalFor(fx, scenario.who);
    const missing: string[] = [];
    const older_pages: string[] = [];
    const dir = mode.kind === "model" ? REPLAY_DIR : (mode.dir ?? REPLAY_DIR);
    const options =
      mode.kind === "model"
        ? { model: mode.model }
        : mode.kind === "replay"
          ? { model: ({ model_id }: { model_id: string }) => replayModel(dir, { onMissing: (key: string) => missing.push(key), onServed: (key: string) => mode.served?.add(key), onOlderPages: (key: string) => older_pages.push(key) }, { scenario: scenario.id, model: model_id }) }
          : { wrap: (m: LanguageModel) => recording(m, dir, { scenario: scenario.id, model: (m as Exclude<LanguageModel, string>).modelId }) };
    // The drafter an act calls reads the fixture, and its model is served or stored as the turn's steps are.
    const gateway: AiGateway = { ...appGateway, generate: (task, input, opts) => generate(task, input, opts, db, { standIn: options.model, wrap: options.wrap }) };
    // The turn's own model, cut once where the scenario says; the drafter's is never cut.
    const cut = { done: false };
    const fail = scenario.fail;
    const turnOptions = fail
      ? { ...options, wrap: (m: LanguageModel) => wrapLanguageModel({ model: (options.wrap?.(m) ?? m) as Exclude<LanguageModel, string>, middleware: cutAfter(fail.after, cut) }) }
      : options;
    const ran = async (started: Started, watch?: ReturnType<typeof latencyWatch>): Promise<Outcome> => {
      await started.stream.pipeTo(new WritableStream({ write: (chunk) => watch?.see(chunk) }));
      return started.done;
    };

    const first = contextFor(db, fx, scenario, scenario.say[0]);
    const opened = openConversation(db, who, { scope: first.rfp_id ? "rfp" : "across", rfp_id: first.rfp_id, title: null });
    if (!opened.ok) throw new Error(`${scenario.id}: ${opened.message}`);
    const conversation_id = opened.conversation.conversation_id;

    const seen = new Set(db.select({ id: S.workflow_events.event_id }).from(S.workflow_events).all().map((e) => e.id));
    const ranBefore = new Set(db.select({ id: S.ai_runs.ai_run_id }).from(S.ai_runs).all().map((r) => r.id));
    const spend_before = (await spendOf(db, who.actor_id, ASK_FIXTURE_NOW)).this_week_usd;
    const before = snapshot(db);
    const turns: TurnRun[] = [];
    const unsent: string[] = [];
    let refused: string | null = null;

    for (const say of scenario.say) {
      // A workflow's words are what the "/" menu offers this person on this page, as the panel reads them.
      const slash = typeof say === "string" ? undefined : say.workflow;
      const offered = slash ? workflowsFor(who, contextFor(db, fx, scenario, say).path).find((w) => w.slash === slash) : undefined;
      if (slash && !offered) {
        refused = `the "/" menu doesn't offer ${slash} to ${scenario.who} on this page, so it wasn't run`;
        break;
      }
      const message = typeof say === "string" ? say : say.text ? say.text : offered ? offered.says : choiceOf(turns.at(-1), say.choice!);
      // A pick with no question to pick from fails the scenario; it never stops the run.
      if (message === null) {
        refused = `the turn before asked no question with a choice ${typeof say === "string" ? "" : say.choice}, so the pick wasn't sent`;
        break;
      }
      const text = resolve(db, fx, message);
      if (typeof say !== "string" && say.queued && !queuedRunsAfter(turns.at(-1)?.status)) {
        unsent.push(text);
        continue;
      }
      const context = { ...contextFor(db, fx, scenario, say), ...(slash ? { workflow: slash } : {}) };
      const wasCut = cut.done;
      // Timed from the moment the message is handed over, as the person's Enter.
      const watch = latencyWatch(realMs());
      const mentions = typeof say !== "string" && say.mentions ? say.mentions.map((k) => ({ person_id: fx.people[k].person_id })) : undefined;
      const files = typeof say !== "string" && say.files ? say.files.map((k) => (fx.files_of[scenario.who as keyof AskFixture["files_of"]] ?? fx.files)[k]) : undefined;
      const started = await startAskTurn(db, who, { conversation_id, message: text, context, ...(mentions ? { mentions } : {}), ...(files ? { files } : {}) }, { ...turnOptions, gateway, now: () => ASK_FIXTURE_NOW });
      if (!started.ok) {
        refused = `${started.code}: ${started.message}`;
        break;
      }
      let outcome = await ran(started, watch);
      let retried: string | undefined;
      // The step was cut in this turn: the person presses Retry, once, and the same turn goes on.
      if (cut.done && !wasCut) {
        retried = `${outcome.status}${outcome.note ? `: ${outcome.note}` : ""}`;
        if (outcome.status !== "failed") {
          refused = `the turn whose step was cut ended ${retried}, not failed, so there was nothing to retry`;
          break;
        }
        const resumed = await resumeAskTurn(db, who, started.turn_id, { ...turnOptions, gateway, now: () => ASK_FIXTURE_NOW });
        if (!resumed.ok) {
          refused = `Retry: ${resumed.code}: ${resumed.message}`;
          break;
        }
        outcome = await ran(resumed);
      }
      const saved = db.select().from(S.ask_parts).where(eq(S.ask_parts.turn_id, started.turn_id)).orderBy(asc(S.ask_parts.ordinal)).all();
      const parts = saved.filter((p) => p.role === "assistant").map((p) => p.part as unknown as Part);
      const pinned = saved.flatMap((p) => ((p.part as { type?: unknown }).type === ITEMS_PART ? pinsRead((p.part as { data?: unknown }).data).map((i) => i.path) : []));
      turns.push({ turn_id: started.turn_id, status: outcome.status, note: outcome.note, path: context.path, message: text, parts, pinned, latency: watch.latency(), ...(retried ? { retried } : {}) });
      if (missing.length) break;
    }
    if (fail && !cut.done && !refused && !missing.length) refused = `no turn called ${fail.after}, so no step was cut`;

    // The person presses the last turn's cards, as the panel sends a press, and what a press starts in the background runs to its end.
    const after: string[] = [];
    const last = turns.at(-1);
    for (const pressing of scenario.press ?? []) {
      if (refused || missing.length) break;
      const action = typeof pressing === "string" ? pressing : pressing.act;
      // What the person filled in on an always-human card, with each token put in; an act card is pressed as it is.
      const edits = typeof pressing === "string" ? undefined : (resolveAll(db, fx, pressing.edits) as Record<string, unknown>);
      const card = last
        ? db
            .select({ id: S.proposed_changes.proposed_change_id })
            .from(S.proposed_changes)
            .where(and(eq(S.proposed_changes.batch_id, last.turn_id), eq(S.proposed_changes.action, action), eq(S.proposed_changes.decision, "pending")))
            .get()
        : undefined;
      if (!card) {
        refused = `the last turn made no ${action} card to press`;
        break;
      }
      const pressed = await press(db, { ...who, via: "ask", correlation_id: `press-${card.id}` }, { card_id: card.id, decision: "accepted", ...(edits ? { edits } : {}) }, undefined, gateway);
      if (!pressed.ok) {
        refused = `pressing ${action}: ${pressed.code}: ${pressed.message}`;
        break;
      }
      after.push(`Pressed ${action}: ${pressed.message}`);
      await drain(db);
    }
    // The person edits a draft on the page before Undo, as anyone might.
    for (const key of scenario.touch ?? []) {
      if (refused || missing.length) break;
      const requirement_id = resolve(db, fx, key);
      const draft = db.select().from(S.response_items).where(eq(S.response_items.requirement_id, requirement_id)).orderBy(desc(S.response_items.version)).get();
      const edited = draft ? editResponse(db, { response_item_id: draft.response_item_id, response_text: `${draft.response_text}\n\nRead and edited by hand.`, actor_id: who.actor_id }) : null;
      if (!edited?.ok) refused = `there was no draft of ${key} to edit`;
    }
    let undoneReport: ScenarioRun["undone"] = null;
    if (scenario.undo && !refused && !missing.length) {
      // What the turn's acts started in the background (the checks after a draft) ends first, as Undo waits for it.
      await drain(db);
      const undone = last ? undoTurn(db, { ...who, via: "button", correlation_id: `undo-${last.turn_id}` }, last.turn_id) : null;
      if (!undone) refused = "no turn ran, so there was nothing to undo";
      else if (!undone.ok) refused = `Undo this turn: ${undone.code}: ${undone.message}`;
      else {
        after.push(`Undo this turn: ${undone.message}`);
        undoneReport = { reversed: undone.reversed, kept: undone.kept };
      }
    }

    const turn_ids = turns.map((t) => t.turn_id);
    const runs = db.select().from(S.ai_runs).all().filter((r) => !ranBefore.has(r.ai_run_id));
    return {
      scenario,
      fx,
      db,
      conversation_id,
      turns,
      unsent,
      missing,
      older_pages,
      refused,
      after,
      undone: undoneReport,
      events: db.select().from(S.workflow_events).all().filter((e) => !seen.has(e.event_id)),
      runs,
      calls: turn_ids.length ? db.select().from(S.action_calls).where(inArray(S.action_calls.correlation_id, turn_ids)).all() : [],
      changed: diff(before, snapshot(db)),
      cost_usd: runs.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0),
      spend_before,
    };
  }), { ...(scenario.acts ? ACTS_ENV : {}), ...(scenario.blocks ? BLOCKS_ENV : {}), ...env, ...(scenario.ceiling === 0 ? { OPENAI_SPEND_CEILING_USD: "0" } : {}) }));
}
