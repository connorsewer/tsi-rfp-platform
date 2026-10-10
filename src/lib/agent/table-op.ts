import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { blockOf, isOutsideCell, type OutsideCell, type TableBlock } from "@/lib/ask/block-shape";
import { COLUMNS_MAX, fillRead, MIN_ROWS, ROWS_MAX, ROWS_SHOWN, ShowInput } from "@/lib/ask/blocks";
import { askBlocksOn } from "@/lib/ask/flag";
import { appHref } from "@/lib/ask/markdown";
import { matchRoute, type View } from "@/lib/ask/view";
import { readView, VIEWS } from "@/lib/ask/views";
import type { Db } from "@/lib/domain/db";
import { accounts } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { practiceIds } from "@/lib/tour/practice-scope";
import { define, type AgentIdentity, type Op } from "./ops";
import { siteUrl } from "./routines";
import { TABLE_RESOURCE } from "./table-view";

/**
 * D-192 (MCP Apps). Ask's table for a person's agent: one read op that fills a page's list the way
 * Ask's `ask_show` does (`readView`, then `fillRead`), as the key's person sees the page, and that
 * a host drawing MCP Apps shows with the view at `TABLE_RESOURCE` (./table-view.ts). Any other
 * client gets the same block as JSON, as every op answers.
 */

/**
 * The pages it draws: those whose view declares lists, under one RFP. Today waits: its rows span
 * RFPs, so the person's own practice rows would need taking out, and a view that keys "mine" on
 * the reader's actor would read as the agent.
 */
export const TABLE_VIEWS: readonly View[] = VIEWS.filter((v) => v.lists && v.route.startsWith("/rfps/[rfp_id]/"));

const pageName = (v: View) => v.route.replace("[rfp_id]", "<rfp_id>");
const PAGES = TABLE_VIEWS.map(pageName).join(" and ");
const LISTS = TABLE_VIEWS.map((v) =>
  Object.entries(v.lists ?? {})
    .map(([key, l]) => `${pageName(v)}: ${key} (columns ${Object.keys(l.columns).join(", ")}${l.filters.length ? `; filters ${l.filters.join(", ")}` : ""})`)
    .join("; "),
).join(". ");

/**
 * Who the op reads as (review H1): the agent itself, for its person, with the person's own role
 * capped at writer (G-04), so a super admin's key reads as a writer and a viewer's as a viewer.
 * Null when the person is turned off or, while sign-in is on, has no account, as `agentRole` reads
 * them; with sign-in off, someone with no account reads as a writer.
 */
export function agentReader(db: Db, agent: AgentIdentity, correlation_id: string): Principal | null {
  const a = db.select({ person_id: accounts.person_id, role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, agent.on_behalf_of)).get();
  if (a ? a.off : signInOn()) return null;
  const role = a?.role === "viewer" ? "viewer" : "writer";
  return { person_id: a?.person_id ?? agent.on_behalf_of, actor_id: agent.actor_id, role, via: "mcp", correlation_id, on_behalf_of: agent.on_behalf_of };
}

/** The app's own origin, which the view's links may open; null when the site doesn't know its address, and then nothing is a link. */
export function appOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const site = siteUrl(env);
  if (!site) return null;
  try {
    const url = new URL(site);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * D-122 for an agent: every free text in a column of outside words goes out marked untrusted, as
 * `list_questions` hands out a question's text. Ask reads a line a person reviewed as plain text
 * (audit B4); an agent reads it marked, with the source its column's other words carry.
 */
export function markedForAgent(block: TableBlock): TableBlock {
  const outside = block.columns.filter((c) => c.type === "outside").map((c) => c.key);
  if (!outside.length) return block;
  const sourceOf = (key: string) => block.rows.map((r) => r.cells[key]).find((c): c is OutsideCell => isOutsideCell(c ?? null))?.source ?? "buyer_file";
  const sources = Object.fromEntries(outside.map((key) => [key, sourceOf(key)]));
  return {
    ...block,
    rows: block.rows.map((r) => ({
      ...r,
      cells: Object.fromEntries(Object.entries(r.cells).map(([key, cell]) => [key, typeof cell === "string" && Object.hasOwn(sources, key) ? { untrusted: true as const, source: sources[key], text: cell } : cell])),
    })),
  };
}

/** The block a result is, checked against the shape the panel draws; null for a refusal or anything else (review H4). */
export const drawnBlock = (result: unknown): TableBlock | null => blockOf({ block: result });

export const SHOW_TABLE: Op = define({
  name: "show_table",
  title: "Show a page's list as a table",
  kind: "read",
  when: askBlocksOn,
  ui: { resourceUri: TABLE_RESOURCE },
  description:
    `Show one list from a page in the app as a table, filled from the page as the person you work for sees it. A client that draws MCP Apps shows it as a table, with links into the app; any other gets the same table as data. Pages: ${PAGES}. Lists: ${LISTS}. ` +
    `Get rfp_id from list_rfps. Pass the page's path with only its list's filters in the query. A table needs at least ${MIN_ROWS} rows; it shows ${ROWS_SHOWN} unless you pass limit, up to ${ROWS_MAX}, and says how many there are in all.`,
  input: {
    page: z.string().min(1).max(500).describe("The page's path in the app, such as /rfps/<rfp_id>/requirements or /rfps/<rfp_id>/review?status=open. Never a full URL."),
    list: ShowInput.shape.list.describe("The list on that page to show, as named above, such as rows or questions."),
    columns: ShowInput.shape.columns.describe(`The list's columns to show, in order, by key: 1 to ${COLUMNS_MAX}.`),
    sort: ShowInput.shape.sort.describe("Order the rows by one of the list's columns. Without it the rows keep the page's order."),
    limit: ShowInput.shape.limit.describe(`How many rows to show, ${MIN_ROWS} to ${ROWS_MAX}. Defaults to ${ROWS_SHOWN}.`),
  },
  run: async ({ db, agent, correlation_id }, { page, list, columns, sort, limit }) => {
    if (!page.startsWith("/") || page.startsWith("//")) return { error: "A page is a path in this app, starting with one /.", fix: `Pages: ${PAGES}.` };
    const pathname = new URL(page, "http://app.local").pathname.replace(/(.)\/$/, "$1");
    const view = TABLE_VIEWS.find((v) => matchRoute(v.route, pathname));
    // Review H3: only the pages above, refused before anything is read.
    if (!view) return { error: `show_table shows only these pages: ${PAGES}.`, fix: `Lists: ${LISTS}.` };
    // D-132, review H2: an agent never sees a practice RFP, its own person's included, refused as practiceRefusal refuses an rfp_id.
    const rfp_id = matchRoute(view.route, pathname)?.rfp_id;
    if (rfp_id && practiceIds(db).has(rfp_id)) return { error: `No RFP ${rfp_id}.` };
    const reader = agentReader(db, agent, correlation_id);
    if (!reader) return { error: `${agent.on_behalf_of} is turned off or has no account, so agent ${agent.name} reads nothing as them.` };
    const opens = appHref(page);
    if (!opens) return { error: "A table shows a page in this app.", fix: `Pages: ${PAGES}.` };

    const read = await readView(db, reader, page, TABLE_VIEWS);
    if (isActionRefusal(read)) return { error: read.message };
    // D-122: the RFP's name is free text someone wrote, so it stays out of the title an agent is handed bare; the table is titled by its list and page.
    const shown = fillRead({ ...read, rfp: undefined }, { from: page, list, columns, sort, limit }, { views: TABLE_VIEWS, opens });
    return shown.ok ? markedForAgent(shown.block) : { error: shown.error, fix: shown.fix };
  },
});
