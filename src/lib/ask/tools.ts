import { tool, type ToolSet } from "ai";
import { and, asc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { document_chunks, package_items, rfp_opportunities } from "@/lib/domain/schema";
import { takesWord } from "@/lib/export/takes-word";
import { sendFile } from "@/lib/people/department-asks";
import { toldBuyer } from "@/lib/library/past-bids";
import { searchContent } from "@/lib/retrieve/search";
import { searchPalette } from "@/lib/shell/palette";
import type { PaletteEntry } from "@/lib/shell/palette-entries";
import { hiddenRfp } from "@/lib/shell/missing";
import { helpTopics, matchHelp } from "@/lib/tour/help";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { atLeast, pressLine, whoWords } from "@/lib/tour/how";
import { whatsNewFor } from "@/lib/tour/whats-new";
import { KEEP_UNREAD } from "@/lib/ingest/file-roles";
import { rfpShortName } from "@/lib/rfp/short-name";
import { ACT_FIND, actFindTool } from "./act-find";
import { actDefsFor, mayAct, outsideReads, toolsFor, type OutsideReads } from "./acts";
import { BLOCKS_PER_TURN, COLUMNS_MAX, fillBlock, MIN_ROWS, PAGE_FIX, pageKey, ShowInput, shownReceipt, turnSoFar, type Shown } from "./blocks";
import { onRfps, peopleNamed } from "./find";
import { askBlocksOn } from "./flag";
import { appHref } from "./markdown";
import { chunkPage, scannedPages, UNCHECKED_SCAN, uncheckedScans } from "./scan-mark";
import { spendOf, turnSpend } from "./spend";
import { outside } from "./untrusted";
import { turnMemo, type Memo, type View } from "./view";
import { readView, viewAt, VIEWS } from "./views";
import { WORD_COPY_KINDS, wordCopy } from "./word-copy";

/**
 * Ask's reads; the acts come from the action definitions (`./acts`). Each runs for the person the turn
 * is for (`principal`), sees only what that person's pages would show them, and labels text from
 * outside TSI with `outside()`, so reading it marks the conversation. A call that can't be served
 * comes back as `{ ok: false, error, fix }`, saying how to call it instead, never as a throw.
 *
 * Names are namespaced by what they reach (`page_`, `app_`, `library_`, `file_`, `spend_`, `ask_`). The set
 * is fixed for a turn, so the cached prefix holds.
 */

export interface ToolContext {
  db: Db;
  principal: Principal;
  /** The turn's id: its correlation id, which this turn's spend is counted by. */
  turn_id: string;
  /** The turn's conversation, which the acts read the mark of. Without it a turn has no acts. */
  conversation_id?: string;
  now?: () => Date;
  views?: readonly View[];
  /** Where a proposing act's model calls go: the app's gateway, unless an eval run stores or replays them. */
  gateway?: AiGateway;
  /** Every id and page path this conversation's tool calls have returned so far, which grows as the turn's steps are saved. */
  read?: ReadonlySet<string>;
}

/** The tool that ends a turn with a question for the person. */
export const CLARIFY = "ask_clarify";
/** The tool that takes the person to a page. */
export const OPEN = "page_open";
/** The tool that shows a list Ask read as a table the app draws (Ask, Drawn). */
export const SHOW = "ask_show";
/** D-272: the tool that says where something is and how it's done, from the app's own help. */
export const HELP = "app_help";

/**
 * Words that ask what changed in the app (D-345): only "what is new", "what changed", "recent changes" and the like,
 * never a plain "new" or "update" in a how-to ("add a new person", "update the owner"), which stays a help question.
 */
const ASKS_NEW = /\bwhat(?:'s| is| has)?\s+(?:new|changed)\b|\b(?:what|which)\s+changes\b|\b(?:recent|latest|new)\s+(?:changes|updates|features)\b|\brelease\s+notes\b|\bchangelog\b/i;
const HOW_TO = /\b(how|where)\b/i;

/** A tool result fits in this many characters of JSON; past it, long lists are cut and say so. */
const RESULT_CHARS = 24_000;
const TEXT_CHARS = 4_000;
/** One `file_read` call returns about this much of a file's text; the rest is read on with `from`. */
const FILE_CHARS = 12_000;

const failed = (error: string, fix: string) => ({ ok: false as const, error, fix });
/** An RFP id no row carries. */
const NO_RFP = "\u0000";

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

/** The palette keys its rows "req:<id>", "lib:<id>"; Ask cites the record's own id, which the citation check knows. */
export const recordIdFromPaletteKey = (key: string) => key.slice(key.indexOf(":") + 1);

/** Words that start an act on the line, which a clarifying choice may never offer. */
export const ON_THE_LINE = /^\s*(approve|submit|send|delete|accept|reject|decide|record|push|promote|sign|authori[sz]e|reopen|archive|mark|assign|give)\b/i;
const LINK = /https?:\/\/|www\.|\]\(|<\/?[a-z]/i;

/** What `page_read` returns for a page, read as `principal`: the app's own first read of a turn (turn.ts) returns the same. */
export async function readPage(db: Db, principal: Principal, path: string, views: readonly View[] = VIEWS, memo: Memo = turnMemo()) {
  const read = await readView(db, principal, path, views, memo);
  if (isActionRefusal(read)) return failed(read.message, PAGE_FIX);
  return { ok: true as const, page: read.title, path: read.path, ...(read.rfp ? { rfp: read.rfp } : {}), data: fit(read.data) };
}

/** The tools for one turn: the reads, and the acts while Ask may act (`toolsFor`). */
export function askTools(ctx: ToolContext): ToolSet {
  const views = ctx.views ?? VIEWS;
  const now = ctx.now ?? (() => new Date());
  // The tools are made once a turn, so the pages it reads share one memo (`turnMemo`).
  const memo = turnMemo();
  let asked = false;
  // Ask, Drawn: what this turn has read and shown, counting a resumed turn's saved steps, so a table shows only a page read in this turn.
  const blocks = askBlocksOn();
  const so = blocks ? turnSoFar(ctx.db, ctx.turn_id) : { shown: 0, read: new Set<string>() };
  // D-217: a table is kept on Insights by an act, so only a person Ask acts for is told its keep.
  const keeps = Boolean(ctx.conversation_id) && mayAct(ctx.principal);

  const page_read = tool({
    description:
      "Read what a page in this app shows the person you are answering for, as data: the same records, in the page's order, under their permissions. Use it for an RFP, its files, requirements, plan, answers, document, review, export, debrief, the library, Today, settings and lists. Text from outside TSI comes back marked `untrusted`.",
    inputSchema: z.object({ path: AppPath }),
    execute: async ({ path }) => {
      const read = await readPage(ctx.db, ctx.principal, path, views, memo);
      if (read.ok) so.read.add(pageKey(path));
      return read;
    },
  });

  // Ask never moves the page. This puts "Open <page>" under the answer for the person to press.
  const page_open = tool({
    description:
      "Put a button under your answer that opens a page in this app when the person presses it, named by the page's title, and lights a row or a card there. Use it when they ask where something is, and after a refusal for the page where the change is made. It never moves the page itself and changes nothing.",
    inputSchema: z.object({
      path: AppPath,
      row: z.string().max(200).optional().describe("The id of the row to light when the person presses the button, from an earlier result."),
      card: z
        .string()
        .max(120)
        .optional()
        .describe("When no row fits: the title of the card to light on that page, word for word as its heading shows it (a card is a box with a heading, such as \"Milestones\" or \"Kick-off questions\"), from the app's help or the page."),
    }),
    execute: async ({ path, row, card }) => {
      // The panel's own rule for a link: a path on this site, never `//` or `/\` to another.
      if (!appHref(path)) return failed("Only pages in this app can be opened.", "Name the page by its path, starting with /.");
      const pathname = pathOf(path);
      const hit = viewAt(pathname, views);
      if (!hit) return failed(`There is no page at ${pathname}.`, "Open a page from the manual's list, with real ids from an earlier result.");
      // The RFP's short name, so a button to another RFP's page says which RFP it opens (D-330).
      // D-132: someone else's practice RFP has none, as an id that was never there.
      const rfpId = hit.params.rfp_id;
      const of = rfpId && !hiddenRfp(ctx.db, rfpId, ctx.principal.actor_id) ? ctx.db.select({ rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get() : undefined;
      const shown = { page: hit.view.title, row: row ?? null, card: card?.trim() || null, ...(of ? { rfp: rfpShortName(of) } : {}) };
      // "The RFP" is the panel an RFP's header opens: its own address lands on the RFP's stage, and `rfp=1` opens the panel there, ahead of any `#`.
      if (hit.view.route === "/rfps/[rfp_id]" && !/[?&]rfp=/.test(path)) {
        const at = path.indexOf("#");
        const [base, hash] = at < 0 ? [path, ""] : [path.slice(0, at), path.slice(at)];
        return { ok: true as const, path: `${base}${base.includes("?") ? "&" : "?"}rfp=1${hash}`, ...shown };
      }
      return { ok: true as const, path, ...shown };
    },
  });

  // D-272: the app's own "How do I…" answers, which ⌘K shows too; the controls are named as they show, held to the code by lib/tour/labels.test.ts.
  const app_help = tool({
    description:
      "Where something is in this app and how it is done, from the app's own help: each answer, the page each way starts on and the buttons, menus, tabs and fields pressed there in order, by the names they show, and who can do it. Call it before you say where any button, menu, tab, field or shortcut is. Pass a few words for what the person wants to do. When the person asks what is new or what changed in the app, put \"what is new\" in words: that returns what_is_new, every dated change since Oct 19, newest first, for the person's role.",
    inputSchema: z.object({ words: z.string().min(2).max(200).describe("What the person wants to do or find, in a few words: \"assign a writer\", \"key dates\".") }),
    execute: async ({ words }) => {
      const found = matchHelp(words, 3, true, helpTopics(teamFeaturesOn()));
      // D-345: a question about what changed gets What is new, the same lines the Help page shows.
      const news = ASKS_NEW.test(words) && !HOW_TO.test(words) ? { what_is_new: whatsNewFor(ctx.principal.role).map((l) => ({ date: l.date, place: l.place, change: l.text })) } : {};
      if (!found.length) return { ok: true as const, found: [], ...news, note: news.what_is_new ? "Answer from what_is_new; the dates are the days each change went live. Help › What is new lists them all." : "The app's help does not cover that. Say you do not know where it is, and name only pages from the manual." };
      return {
        ok: true as const,
        ...news,
        found: found.map((t) => ({
          how: `How do I ${t.q}?`,
          answer: t.a,
          ways: t.ways.map((w) => ({ page: views.find((v) => v.route === w.start)?.title ?? null, path: w.start, ...(w.press.length ? { press: pressLine(w.press) } : {}) })),
          who: whoWords(t.who),
          ...(atLeast(ctx.principal.role, t.who) ? {} : { not_you: true }),
        })),
        note: "A path with [rfp_id] or another [segment] is on each record: put the record's real id in it before you open it. not_you: the person's role cannot do it, so say who can.",
      };
    },
  });

  const entry = (from: "buyer_file" | null) => (e: PaletteEntry) => ({ id: recordIdFromPaletteKey(e.id), label: from ? outside(from, e.label) : e.label, detail: e.detail ?? null, opens: e.href });

  const app_search = tool({
    description:
      "Find RFPs, the buyer's questions and requirements, TSI's answers and library entries by words, as the app's search box does. Pass rfp_id to look inside one RFP first. Read a result's page for the whole record. Cite each result you use by its id, as [[id]]. It also turns a name into the id an act takes: people on People by name (an act's owner_id), and plan tasks (task_id), milestones (milestone_id) and Document sections (section_id) by title, on rfp_id or else across your recent open RFPs; pass rfp_id for another. Search with the name's own words. A person found here is never the expert a question goes to: `to` is only ever someone the person picked with @.",
    inputSchema: z.object({
      query: z.string().min(2).max(200),
      rfp_id: z.string().optional().describe("An RFP's id from an earlier result, to search its questions and answers."),
    }),
    execute: async ({ query, rfp_id }) => {
      // D-132: someone else's practice RFP is searched as an id no RFP has, so it finds what a wrong id finds.
      const r = searchPalette(ctx.db, { query, rfpId: rfp_id && hiddenRfp(ctx.db, rfp_id, ctx.principal.actor_id) ? NO_RFP : (rfp_id ?? null) });
      const questions = r.requirements.map(entry("buyer_file"));
      const unchecked = uncheckedScans(ctx.db, questions.map((q) => q.id));
      // Names to ids for acts, on the RFP named or else the palette's own recent open RFPs, each read through its page's view as the person.
      const on = rfp_id ? [{ id: rfp_id, label: rfp_id }] : searchPalette(ctx.db, { query: "" }).rfps.map((e) => ({ id: e.id.slice(e.id.indexOf(":") + 1), label: e.label }));
      const found = await onRfps(ctx.db, (path) => readView(ctx.db, ctx.principal, path, views, memo), on, query);
      return {
        ok: true as const,
        rfps: r.rfps.map(entry(null)),
        // A requirement's line and the question an answer answers are the buyer's words.
        questions: questions.map((q) => (unchecked.has(q.id) ? { ...q, scan: UNCHECKED_SCAN } : q)),
        questions_from: r.requirementsScope ?? null,
        answers: (r.answers ?? []).map(entry("buyer_file")),
        library: r.library.map(entry(null)),
        people: peopleNamed(ctx.db, query),
        tasks: found.tasks,
        milestones: found.milestones,
        sections: found.sections,
      };
    },
  });

  const library_search = tool({
    description:
      "Search the library the way drafting does: approved and imported answers TSI may cite, best first, with a snippet of each. Read /content/<id> for an entry in full, with where it was used. Cite each entry you use by its id, as [[id]].",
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

  // D-194 3f (from D-154): what TSI sent one buyer in shipped proposals, in full, for "what have we told Denver Health?".
  const told_buyer = tool({
    description:
      "Everything TSI sent one buyer in past sent proposals, newest first: each piece is the buyer's question and TSI's answer, with the bid and when it went. Pass words to keep only pieces containing all of them. Use it for what TSI has told a buyer before; use library_search for what TSI may say now. Cite a piece by its entry id, as [[id]], when it has one; otherwise name the bid and date.",
    inputSchema: z.object({
      buyer: z.string().min(2).max(200).describe("The buyer's name, or part of it."),
      words: z.string().max(200).optional().describe("Words every piece must contain."),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    execute: async ({ buyer, words, limit = 20 }) => {
      // Someone else's practice RFP stays out, as it does everywhere (D-132).
      const r = toldBuyer(ctx.db, buyer, words, 500);
      const list = r.list.filter((p) => !p.rfp_id || !hiddenRfp(ctx.db, p.rfp_id, ctx.principal.actor_id));
      return {
        ok: true as const,
        pieces: list.length,
        bids: new Set(list.map((p) => p.bid_key)).size,
        list: list.slice(0, limit).map((p) => ({
          bid: p.bid_key,
          buyer: outside("buyer_file", p.buyer),
          shipped_on: p.shipped_on,
          outcome: p.outcome,
          entry: p.content_item_id,
          rfp_id: p.rfp_id,
          // The buyer's question, and the answer as the shipped file has it: a document's words, not the library's.
          question: outside("buyer_file", p.question),
          answer: outside("library_import", p.answer_text.length > 2000 ? `${p.answer_text.slice(0, 2000)}…` : p.answer_text),
        })),
      };
    },
  });

  const file_read = tool({
    description:
      "Read a file in an RFP's package as the app stored its text, a line (a page, paragraph or sheet row) at a time: an addendum, the RFP itself, a form. Find the file's id on the RFP's Files and checks page (/rfps/<rfp_id>/package). A long file comes in parts; pass `from` to read on. Cite each line you use by its id, as [[id]].",
    inputSchema: z.object({
      file_id: z.string().min(1).describe("The file's id, from the Files and checks page."),
      from: z.number().int().min(1).optional().describe("The line to start at, from an earlier part's next_from. Defaults to the first."),
    }),
    execute: async ({ file_id, from = 1 }) => {
      const file = ctx.db.select().from(package_items).where(eq(package_items.package_item_id, file_id)).get();
      if (!file) return failed("There is no file with that id.", "Read /rfps/<rfp_id>/package and use a file's id from it.");
      // Only a file the RFP's Files and checks page lists for this person: the page's own rules say what Ask may read.
      const listed = await readView(ctx.db, ctx.principal, `/rfps/${file.rfp_id}/package`, views, memo);
      if (isActionRefusal(listed) || !(listed.data as { files?: Array<{ id: string }> }).files?.some((f) => f.id === file_id))
        return failed("There is no file with that id.", "Read /rfps/<rfp_id>/package and use a file's id from it.");
      // D-283: a person kept this file without reading it, so no text of it is read here, even one taken out before.
      if (file.document_type === KEEP_UNREAD) return failed("A person chose to keep this file without reading it, so the app has no text from it.", "Say so, and point the person to the file on the Files and checks page.");
      const rows = ctx.db
        .select({ id: document_chunks.chunk_id, ordinal: document_chunks.ordinal, kind: document_chunks.locator_type, at: document_chunks.locator_value, text: document_chunks.text })
        .from(document_chunks)
        .where(and(eq(document_chunks.package_item_id, file_id), gte(document_chunks.ordinal, from - 1)))
        .orderBy(asc(document_chunks.ordinal))
        .all();
      // The file's name and every line are the buyer's words.
      const name = outside("buyer_file", file.original_filename ?? file.normalized_display_name);
      if (!rows.length)
        return file.text_extracted_at
          ? failed(from > 1 ? `The file ends before line ${from}.` : "This file has no text the app could read.", "Read the file's page, or tell the person to open the file.")
          : failed("The app has not read this file's text yet.", "Say so, and point the person to the file on the Files and checks page.");
      const lines: Array<{ id: string; line: number; at: string; text: ReturnType<typeof outside>; scan?: string; cut?: string }> = [];
      const scans = scannedPages(ctx.db, file_id);
      let chars = 0;
      for (const r of rows) {
        if (lines.length && chars + r.text.length > FILE_CHARS) break;
        // A line longer than one read (a dense page) comes cut, and says so: reading on starts at the next line.
        const long = r.text.length > FILE_CHARS;
        const page = chunkPage(r.kind, r.at);
        const scan = page == null ? undefined : scans.get(page);
        lines.push({ id: r.id, line: r.ordinal + 1, at: `${r.kind} ${r.at}`, text: outside("buyer_file", long ? `${r.text.slice(0, FILE_CHARS)}…` : r.text), ...(scan && { scan }), ...(long && { cut: `Only the first ${FILE_CHARS.toLocaleString("en-US")} of its ${r.text.length.toLocaleString("en-US")} characters. Tell the person the rest is in the file itself.` }) });
        chars += r.text.length;
      }
      const last = lines.at(-1)!.line;
      return { ok: true as const, file: { id: file_id, name, rfp_id: file.rfp_id, opens: `/rfps/${file.rfp_id}/package` }, lines, next_from: rows.length > lines.length ? last + 1 : null };
    },
  });

  // A Word copy is a link the person downloads themselves, never a file Ask builds or sends.
  const word_copy = tool({
    description:
      "Give the person a link to download a Word copy of an RFP, as its Export menu does: the whole draft as it stands, to edit and upload back (draft); the approved answers for the buyer (approved); or the branded proposal (proposal). It builds and sends nothing; the panel shows the link, and the person's own click downloads it. Say what the copy holds; do not write the link yourself.",
    inputSchema: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id, from an earlier result."),
      kind: z.enum(WORD_COPY_KINDS).describe("draft, approved or proposal."),
    }),
    execute: async ({ rfp_id, kind }) => {
      // Only an RFP whose page this person can read: the page's own rules say what Ask may hand them.
      const page = await readView(ctx.db, ctx.principal, `/rfps/${rfp_id}`, views, memo);
      if (isActionRefusal(page)) return failed("There is no RFP with that id.", "Find the RFP with app_search and use its id.");
      const made = wordCopy(ctx.db, rfp_id, kind);
      if (!made.ok) return failed(made.error, "Tell the person why, and offer another copy if one fits.");
      return { ok: true as const, word_copy: made.copy };
    },
  });

  // D-409: the gates of one send to a department, as the dialog's Download Excel and Word give them after the send. A link
  // the person downloads themselves; Ask asks which format and never picks, and sends nothing.
  const gates_file = tool({
    description:
      "Give the person a link to download the gates of one send to a department, as Excel or Word, to attach to their own email, as the send dialog does. Ask which format if the person did not say; never pick one. It builds and sends nothing; the panel shows the link. Say what it holds; do not write the link yourself.",
    inputSchema: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id, from an earlier result."),
      send_id: z.string().min(1).describe("The send's id: department_send's result, or send_id on the department's page."),
      department_id: z.string().min(1).describe("The department the send went to, from the same place."),
      format: z.enum(["xlsx", "docx"]).describe("xlsx for Excel or docx for Word, as the person said."),
    }),
    execute: async ({ rfp_id, send_id, department_id, format }) => {
      const page = await readView(ctx.db, ctx.principal, `/rfps/${rfp_id}`, views, memo);
      if (isActionRefusal(page)) return failed("There is no RFP with that id.", "Find the RFP with app_search and use its id.");
      const made = sendFile(ctx.db, { rfp_id, send_id, department_id, format });
      if (!made.ok) return failed(made.error, "Read the department's page for its sends, and use one of those.");
      return { ok: true as const, gates_file: made.file };
    },
  });

  const spend_mine = tool({
    description: "What the person has spent on AI in their allowance period against that allowance, and what this turn has spent so far. A writer's or viewer's period is the week (since Monday 00:00 TSI time); a super admin's is the day (since midnight on the team's clock). AI spend counts everything they start, not only Ask.",
    inputSchema: z.object({}),
    execute: async () => {
      const { since, period, this_week_usd, allowance_usd } = await spendOf(ctx.db, ctx.principal.actor_id, now());
      return { ok: true as const, since, period, this_week_usd, allowance_usd, this_turn_usd: turnSpend(ctx.db, [ctx.turn_id]).get(ctx.turn_id) ?? 0 };
    },
  });

  const ask_clarify = tool({
    description:
      "Ask the person one short question when you cannot tell what they mean, such as which RFP, and stop. Offer up to four plain choices and say what you will do if they skip. Use it at most once a turn, never for an approval, a submission, a send or any other act a person must do themselves.",
    inputSchema: z.object({
      question: z.string().min(3).max(200),
      choices: z.array(z.string().min(1).max(80)).min(1).max(4).describe("Plain text, no links. Each choice is sent as the person's next message."),
      skip: z.string().min(3).max(120).describe("What you will do if they skip, as a short phrase."),
    }),
    execute: async ({ question, choices, skip }) => {
      if (asked) return failed("You already asked a question this turn.", "Answer with what you have, or end the turn.");
      if ([question, skip, ...choices].some((s) => LINK.test(s))) return failed("A question and its choices are plain text.", "Take out the links and markup.");
      const acts = choices.filter((c) => ON_THE_LINE.test(c));
      if (acts.length) return failed(`A choice cannot offer an act: ${acts.join("; ")}.`, "Offer what the person might mean, such as an RFP or a page, and let them act on the page.");
      asked = true;
      return { ok: true as const, asked: question, choices, skip };
    },
  });

  // Ask, Drawn: the model names a page it read, a list the page declares and its columns; the app fills every cell (blocks.ts).
  const ask_show = tool({
    description: `Show the person a list you read in this turn as a table under your answer. The app fills every cell from the page's own records for the person; you name the page (the path and query you passed page_read), one of its lists and up to ${COLUMNS_MAX} of that list's columns, from the manual's Tables. Read the page, say the answer in a sentence, then call this. Only for a list of ${MIN_ROWS} or more rows that a table says better than words; never for one fact, and at most ${BLOCKS_PER_TURN} a turn.`,
    inputSchema: ShowInput,
    execute: async (input): Promise<Shown> => {
      if (so.shown >= BLOCKS_PER_TURN) return { ok: false, error: `You have shown ${BLOCKS_PER_TURN} tables in this turn.`, fix: "Answer the rest in sentences, citing the pages." };
      const shown = await fillBlock(ctx.db, ctx.principal, input, { views, memo, read: so.read });
      if (shown.ok) so.shown++;
      return shown;
    },
    // The model is told what it showed, never the rows again: it re-reads the page for anything more.
    // A person who may act is told the table's keep, which insights_keep_table names it by (D-217).
    toModelOutput: ({ toolCallId, input, output }) => ({ type: "json", value: shownReceipt(input, output, keeps ? toolCallId : undefined) as never }),
  });

  // A Word copy is a writer's or a super admin's to take, as the routes hold it: nobody else is offered one.
  const reads = { page_read, page_open, app_search, app_help, library_search, told_buyer, file_read, ...(takesWord(ctx.principal.role) ? { word_copy, gates_file } : {}), spend_mine, ask_clarify, ...(blocks ? { ask_show } : {}) };
  if (!ctx.conversation_id || !mayAct(ctx.principal)) return reads;
  // An act in the same step as a read that returns outside text is marked too.
  const read = outsideReads();
  // D-214: act_find searches the same acts the tools are made from; a turn offers the page's and finds the rest (act-find.ts).
  const defs = actDefsFor(ctx.principal);
  return { ...watched(reads, read), [ACT_FIND]: actFindTool(defs), ...toolsFor({ db: ctx.db, principal: ctx.principal, turn_id: ctx.turn_id, conversation_id: ctx.conversation_id, memo, outside: read, gateway: ctx.gateway, read: ctx.read, defs }) };
}

/** The reads, each call tracked from the moment it starts, so an act knows what they brought back. */
function watched(reads: ToolSet, read: OutsideReads): ToolSet {
  return Object.fromEntries(
    Object.entries(reads).map(([name, t]) => {
      const run = t.execute;
      return [name, run ? { ...t, execute: (input: unknown, opts: Parameters<typeof run>[1]) => read.track(Promise.resolve(run(input, opts))) } : t];
    }),
  );
}

