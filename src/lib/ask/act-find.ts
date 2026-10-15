import { tool, type StepResult, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import type { ActionDef } from "@/lib/actions/define";
import { pageActs } from "./act-pages";
import { actWay } from "./acts";
import { FILES_PART } from "./file-part";

/**
 * D-214. A turn doesn't send the model every act the person may take: it starts with the acts of the page
 * they're on (`act-pages.ts`) and those this conversation already called or found, and `act_find` finds
 * any other, which is the model's from its next step. Every act tool is still built for the turn and only
 * the ones offered narrow (the SDK's `activeTools`), so an act runs, refuses and cards exactly as before,
 * and a saved call to any of them still reads back.
 */
export const ACT_FIND = "act_find";

/** The most acts one search returns. */
export const FOUND_MAX = 6;

/** Words that don't say which act, left out of a search and of what it searches. */
const STOP = new Set(["a", "an", "the", "to", "of", "for", "on", "in", "at", "and", "or", "my", "me", "i", "we", "our", "you", "your", "this", "that", "it", "its", "is", "be", "as", "by", "with", "from", "please", "can", "could", "would", "will", "do", "so", "all", "one"]);

/** A word's stem, roughly, so "approved", "approving", "approval" and "approve" are one word. */
function stem(word: string): string {
  if (word.length <= 3) return word;
  const cut = word.replace(/(?:ing|ed|es|al|s|e)$/, "");
  return cut.length >= 3 ? cut : word;
}

/** A text's words, stemmed, without the stop words. An act's name splits on "_". */
export function searchWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)).map(stem);
}

/**
 * The acts that match a few words for a change, best first: each word scores in the act's name, its
 * title and what it does, in that order of weight. An act no word matches isn't returned.
 */
export function findActs(defs: readonly ActionDef[], query: string, max = FOUND_MAX): ActionDef[] {
  const wanted = [...new Set(searchWords(query))];
  if (!wanted.length) return [];
  return defs
    .map((def, order) => {
      const name = new Set(searchWords(def.name.replace(/_/g, " ")));
      const title = new Set(searchWords(def.title));
      const does = new Set(searchWords(def.describe ?? ""));
      const score = wanted.reduce((n, w) => n + (name.has(w) ? 3 : 0) + (title.has(w) ? 2 : 0) + (does.has(w) ? 1 : 0), 0);
      return { def, order, score };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, max)
    .map((m) => m.def);
}

/** What act_find returns: the acts it found, as the person may take them, and what the model does next. */
export type Found = { ok: true; acts: Array<{ name: string; title: string; does: string; way: NonNullable<ReturnType<typeof actWay>> }>; next: string };

const FOUND_NEXT = "Each of these is one of your tools from your next step. Call the one that does what the person asked; if none does, say who makes the change and where.";
const NONE_FOUND = "No act matches those words. Try other words for the change, or say who makes it and where (Who does it).";

/** `act_find`, over the acts the person may take this turn (`actDefsFor`): the same list their act tools come from. */
export function actFindTool(defs: readonly ActionDef[]) {
  return tool({
    description: `Find an act you may take that isn't among your tools now, such as one on another page. Give a few words for the change the person asked for, such as "assign a task" or "record the buyer's answer". It returns up to ${FOUND_MAX} acts that match, and each is one of your tools from your next step.`,
    inputSchema: z.object({ query: z.string().min(2).max(200).describe("A few words for the change, not the person's whole message.") }),
    execute: async ({ query }): Promise<Found> => {
      const acts = findActs(defs, query).map((d) => ({ name: d.name, title: d.title, does: d.describe ?? "", way: actWay(d)! }));
      return { ok: true, acts, next: acts.length ? FOUND_NEXT : NONE_FOUND };
    },
  });
}

/** The acts that take what a read returned, offered once it returns it: a table ask_show drew can be kept on Insights (D-217). */
const TAKES: Record<string, readonly string[]> = { ask_show: ["insights_keep_table"] };

/**
 * The act names a tool call or result names: the act itself, what act_find found, or the acts that take
 * what a read returned (`TAKES`). A call refused as not offered counts, as the model knew its name.
 */
function named(tool: string, output: unknown, acts: ReadonlySet<string>, into: Set<string>): void {
  if (acts.has(tool)) into.add(tool);
  if ((output as { ok?: unknown } | undefined)?.ok === true) for (const act of TAKES[tool] ?? []) if (acts.has(act)) into.add(act);
  if (tool !== ACT_FIND) return;
  for (const found of (output as Partial<Found> | undefined)?.acts ?? []) if (acts.has(found?.name)) into.add(found.name);
}

/** The acts that place a file the person attached (D-218), offered once a message in the conversation carries one. */
export const FILE_ACTS: readonly string[] = ["library_add_document", "package_add_files"];

/** The acts this conversation called or found before this turn, from its saved messages, and the file acts once the person attached a file. */
export function actsInHistory(history: readonly UIMessage[], acts: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const m of history)
    for (const p of m.parts) {
      if (p.type.startsWith("tool-")) named(p.type.slice(5), (p as { output?: unknown }).output, acts, out);
      else if (p.type === FILES_PART && m.role === "user") for (const act of FILE_ACTS) if (acts.has(act)) out.add(act);
    }
  return out;
}

/** The acts this turn's steps called or found. */
export function actsInSteps(steps: ReadonlyArray<Pick<StepResult<ToolSet>, "content">>, acts: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const step of steps)
    for (const c of step.content) if (c.type === "tool-call" || c.type === "tool-result" || c.type === "tool-error") named(c.toolName, c.type === "tool-result" ? c.output : undefined, acts, out);
  return out;
}

/**
 * The tools offered on each step of a turn: every read, act_find, and the acts the turn starts with (the
 * page's, and what the conversation called or found), plus any this turn's steps called or found. In the
 * order `tools` has them, so the list a step sends only grows. Null when the turn has no act tools.
 */
export function offeredTools(tools: ToolSet, acts: ReadonlySet<string>, path: string, history: readonly UIMessage[]): ((steps: ReadonlyArray<Pick<StepResult<ToolSet>, "content">>) => string[]) | null {
  if (!acts.size) return null;
  const starting = new Set([...pageActs(path), ...actsInHistory(history, acts)]);
  return (steps) => {
    const more = actsInSteps(steps, acts);
    return Object.keys(tools).filter((name) => !acts.has(name) || starting.has(name) || more.has(name));
  };
}
