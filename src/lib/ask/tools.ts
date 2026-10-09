import { and, eq, ne, sql } from "drizzle-orm";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { getSpendWindowStart } from "@/lib/ai-gateway/settings";
import { allowanceFor, spendWindowStart } from "@/lib/ai-gateway/spend";
import type { Db } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { searchContent } from "@/lib/retrieve/search";
import { searchPalette } from "@/lib/shell/palette";
import type { PaletteEntry } from "@/lib/shell/palette-entries";
import { outside } from "./untrusted";
import { matchRoute, type View } from "./view";
import { readView, VIEWS } from "./views";

/**
 * WO-ask step 1 item 4. Ask's tools in step 1, every one a read. Each runs for the person the turn
 * is for (`principal`), sees only what that person's pages would show them, and labels text from
 * outside TSI with `outside()`, so reading it marks the conversation. A call that can't be served
 * comes back as `{ ok: false, error, fix }`, saying how to call it instead, never as a throw.
 *
 * Names are namespaced by what they reach (`page_`, `app_`, `library_`, `spend_`, `ask_`). The set
 * is fixed for a turn, so the cached prefix holds.
 */

export interface ToolContext {
  db: Db;
  principal: Principal;
  /** The turn's id: its correlation id, which this turn's spend is counted by. */
  turn_id: string;
  now?: () => Date;
  views?: readonly View[];
}

/** The tool that ends a turn with a question for the person. */
export const CLARIFY = "ask_clarify";
/** The tool that takes the person to a page. */
export const OPEN = "page_open";

/** A tool result fits in this many characters of JSON; past it, long lists are cut and say so. */
const RESULT_CHARS = 24_000;
const TEXT_CHARS = 4_000;

const failed = (error: string, fix: string) => ({ ok: false as const, error, fix });

/**
 * A copy of `value` short enough to send: long lists keep their first items and say how many
 * more there are, and long text is clipped. Labels on untrusted text stay on.
 */
export function fit<T>(value: T, chars = RESULT_CHARS): T | unknown {
  const size = (v: unknown) => JSON.stringify(v)?.length ?? 0;
  if (size(value) <= chars) return value;
  for (const keep of [25, 10, 5, 2]) {
    const cut = shorten(value, keep);
    if (size(cut) <= chars) return cut;
  }
  return { cut: true, note: "Too long to read whole. Read a narrower page: one section, one question, or a query." };
}

function shorten(value: unknown, keep: number): unknown {
  if (typeof value === "string") return value.length > TEXT_CHARS ? `${value.slice(0, TEXT_CHARS)}…` : value;
  if (Array.isArray(value)) {
    const head = value.slice(0, keep).map((v) => shorten(v, keep));
    return value.length > keep ? [...head, `…and ${value.length - keep} more, not shown`] : head;
  }
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shorten(v, keep)]));
  return value;
}

/** A path inside the app, as a person would type it after the host. */
const AppPath = z
  .string()
  .min(1)
  .max(500)
  .describe("A page in this app, by its path and query, such as /rfps/<rfp_id>/plan or /today?view=waiting. Never a full URL.");

const pathOf = (raw: string) => new URL(raw, "http://app.local").pathname.replace(/(.)\/$/, "$1");

/** Words that start an act on the line, which a clarifying choice may never offer (red team R-21). */
const ON_THE_LINE = /^\s*(approve|submit|send|delete|accept|reject|decide|record|push|promote|sign|authori[sz]e|reopen|archive|mark|assign|give)\b/i;
const LINK = /https?:\/\/|www\.|\]\(|<\/?[a-z]/i;

/** The step 1 tools for one turn. */
export function askTools(ctx: ToolContext): ToolSet {
  const views = ctx.views ?? VIEWS;
  const now = ctx.now ?? (() => new Date());
  let asked = false;

  const page_read = tool({
    description:
      "Read what a page in this app shows the person you're answering for, as data: the same records, in the page's order, under their permissions. Use it for an RFP, its files, requirements, plan, answers, document, review, export, debrief, the library, Today, settings and lists. Text from outside TSI comes back marked `untrusted`.",
    inputSchema: z.object({ path: AppPath }),
    execute: async ({ path }) => {
      const read = await readView(ctx.db, ctx.principal, path, views);
      if (isActionRefusal(read)) return failed(read.message, "Use a path from the manual's list of pages, with real ids from an earlier result, such as /rfps/<rfp_id>/plan.");
      return { ok: true as const, page: read.title, path: read.path, data: fit(read.data) };
    },
  });

  const page_open = tool({
    description:
      "Take the person to a page in this app, and light the row or control they asked about. Use it when they ask where something is or to open a page. It changes nothing.",
    inputSchema: z.object({
      path: AppPath,
      highlight: z.string().max(200).optional().describe("The id of the row, or the name of the control, to light once the page opens."),
    }),
    execute: async ({ path, highlight }) => {
      if (!path.startsWith("/") || path.startsWith("//")) return failed("Only pages in this app can be opened.", "Name the page by its path, starting with /.");
      const pathname = pathOf(path);
      if (!views.some((v) => matchRoute(v.route, pathname))) return failed(`There's no page at ${pathname}.`, "Open a page from the manual's list, with real ids from an earlier result.");
      return { ok: true as const, opened: path, highlight: highlight ?? null };
    },
  });

  const entry = (from: "buyer_file" | null) => (e: PaletteEntry) => ({ id: e.id, label: from ? outside(from, e.label) : e.label, detail: e.detail ?? null, opens: e.href });

  const app_search = tool({
    description:
      "Find RFPs, the buyer's questions and requirements, TSI's answers and library entries by words, as the app's search box does. Pass rfp_id to look inside one RFP first. Read a result's page for the whole record.",
    inputSchema: z.object({
      query: z.string().min(2).max(200),
      rfp_id: z.string().optional().describe("An RFP's id from an earlier result, to search its questions and answers."),
    }),
    execute: async ({ query, rfp_id }) => {
      const r = searchPalette(ctx.db, { query, rfpId: rfp_id ?? null });
      return {
        ok: true as const,
        rfps: r.rfps.map(entry(null)),
        // A requirement's line and the question an answer answers are the buyer's words.
        questions: r.requirements.map(entry("buyer_file")),
        questions_from: r.requirementsScope ?? null,
        answers: (r.answers ?? []).map(entry("buyer_file")),
        library: r.library.map(entry(null)),
      };
    },
  });

  const library_search = tool({
    description:
      "Search the library the way drafting does: approved and imported answers TSI may cite, best first, with a snippet of each. Read /content/<id> for an entry in full, with where it was used.",
    inputSchema: z.object({ query: z.string().min(2).max(200), limit: z.number().int().min(1).max(20).optional() }),
    execute: async ({ query, limit = 8 }) => ({
      ok: true as const,
      entries: searchContent(ctx.db, { query, usableOnly: true, limit, mode: "library", now: now() }).map((h) => ({
        id: h.content_item_id,
        title: h.title,
        trust: h.trust_status,
        // An import nobody has reviewed is a document's words, not TSI's yet.
        snippet: h.trust_status === "imported_unreviewed" ? outside("library_import", h.snippet) : h.snippet,
        lines_of_business: h.line_of_business_tags,
        used: h.usage_count ?? 0,
        partial_match: h.near ?? false,
        opens: `/content/${h.content_item_id}`,
      })),
    }),
  });

  const spend_mine = tool({
    description: "What the person has spent on AI this week (since Monday 00:00 TSI time) against their allowance, and what this turn has spent so far. AI spend counts everything they start, not only Ask.",
    inputSchema: z.object({}),
    execute: async () => {
      const since = spendWindowStart(await getSpendWindowStart(ctx.db), now());
      const spent = (where: ReturnType<typeof eq>) =>
        ctx.db
          .select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
          .from(ai_runs)
          .where(and(where, ne(ai_runs.status, "refused_ceiling"), sql`coalesce(${ai_runs.judge_adapter}, '') != 'typesafe'`))
          .get()?.usd ?? 0;
      const week = spent(and(eq(ai_runs.spend_owner, ctx.principal.actor_id), sql`${ai_runs.generated_at} >= ${since}`)!);
      return {
        ok: true as const,
        since,
        this_week_usd: round(week),
        allowance_usd: allowanceFor(ctx.db, ctx.principal.actor_id),
        this_turn_usd: round(spent(eq(ai_runs.correlation_id, ctx.turn_id))),
      };
    },
  });

  const ask_clarify = tool({
    description:
      "Ask the person one short question when you can't tell what they mean, such as which RFP, and stop. Offer up to four plain choices and say what you'll do if they skip. Use it at most once a turn, never for an approval, a submission, a send or any other act a person must do themselves.",
    inputSchema: z.object({
      question: z.string().min(3).max(200),
      choices: z.array(z.string().min(1).max(80)).min(1).max(4).describe("Plain text, no links. Each choice is sent as the person's next message."),
      skip: z.string().min(3).max(120).describe("What you'll do if they skip, as a short phrase."),
    }),
    execute: async ({ question, choices, skip }) => {
      if (asked) return failed("You already asked a question this turn.", "Answer with what you have, or end the turn.");
      if ([question, skip, ...choices].some((s) => LINK.test(s))) return failed("A question and its choices are plain text.", "Take out the links and markup.");
      const acts = choices.filter((c) => ON_THE_LINE.test(c));
      if (acts.length) return failed(`A choice can't offer an act: ${acts.join("; ")}.`, "Offer what the person might mean, such as an RFP or a page, and let them act on the page.");
      asked = true;
      return { ok: true as const, asked: question, choices, skip };
    },
  });

  return { page_read, page_open, app_search, library_search, spend_mine, ask_clarify };
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;
