import { isActionRefusal, type ActionRefusal } from "@/lib/actions/refusal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { itemPath } from "./item-path";
import { fit } from "./tools";
import type { ViewRead } from "./views";

/**
 * The records a person pinned to Ask with "Add to Ask" on a row menu, read for each message as
 * if Ask had opened that record's page. Each is read through its page's own Ask view, as the person
 * (`readView`, with the turn's memo), and only that record's row is kept, so the view decides role
 * and outside marking and there is no second visibility rule. A record the person can't see, a
 * forged id and a missing one read the same: `NOT_FOUND`. The ids come from the person's press;
 * nothing a pin carries gives a right to act, and every act checks the record itself.
 */

export const ITEM_KINDS = ["rfp", "task", "milestone", "question", "library", "finding"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** A pin as `POST /api/ask` takes it: what it is and its id, with its RFP for the kinds that live on one. */
export interface AskItem {
  kind: ItemKind;
  id: string;
  rfp_id?: string | null;
}

/** The most records one message carries. */
export const MAX_ITEMS = 8;
/** About how much of one record the model reads, so a full tray of eight is about one page read's size. */
const ITEM_CHARS = 3_000;

export { ITEMS_PART } from "./pins";

/** What a pin reads as when the person can't see it, or it isn't there: one sentence for every reason. */
export const NOT_FOUND = sentence(REFUSALS.item_unread());

/** A pin as it read when its message was sent: the record's row on its page, or the one sentence. */
export type ReadItem = { kind: ItemKind; id: string; rfp_id: string | null; path: string; title: string | null; label: string | null } & ({ data: unknown } | { says: string });

type Read = (path: string) => Promise<ViewRead | ActionRefusal>;

type Row = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { text?: unknown }).text === "string" ? (v as { text: string }).text : null);

/** The record's own row in what its page's view returned, and the name the chip shows; null when the view didn't return it. */
function rowOf(item: AskItem, data: unknown): { row: unknown; label: string | null } | null {
  const d = (data ?? {}) as Row;
  switch (item.kind) {
    case "rfp": {
      const rfp = d.rfp as Row | undefined;
      if (rfp?.rfp_id !== item.id) return null;
      // The overview's header only: what the RFP is and where it stands, not every stage it frames.
      return { row: { rfp: { name: rfp.name, issuer: rfp.issuer, state: rfp.state, due: rfp.due, submission_time_zone: rfp.submission_time_zone }, deal_owner: d.deal_owner, lead: d.lead, stage: d.stage }, label: text(rfp.name) };
    }
    case "library":
      return d.id === item.id ? { row: data, label: text(d.title) } : null;
    case "task":
    case "milestone": {
      const row = ((d[`${item.kind}s`] as Row[] | undefined) ?? []).find((r) => r.id === item.id);
      return row ? { row, label: text(row.title) } : null;
    }
    case "finding": {
      // D-193: one of what the system noticed on the Overview, as the page shows it now; handled since, it isn't there.
      const row = ((d.system_noticed as Row[] | undefined) ?? []).find((r) => r.id === item.id);
      return row ? { row, label: text(row.finding) } : null;
    }
    case "question": {
      const open = d.open as { question?: Row } | null | undefined;
      // The Answers view opens its first question when the one asked for isn't there: only the one pinned counts.
      return open?.question?.requirement_id === item.id ? { row: open, label: text(open.question.label) } : null;
    }
  }
}

/** Kinds that live on an RFP, read on one of its pages. */
const onRfp = (kind: ItemKind) => kind !== "rfp" && kind !== "library";

/**
 * One pin read through its page's view: the page as read and the record's own row on it, or no row
 * when the view didn't return it (the person can't see it, it isn't there, or it isn't on that RFP).
 */
export async function readItem(read: Read, item: AskItem): Promise<{ path: string; page: ViewRead | null; found: { row: unknown; label: string | null } | null }> {
  const path = itemPath(item);
  const got = onRfp(item.kind) && !item.rfp_id ? null : await read(path);
  const page = got && !isActionRefusal(got) ? got : null;
  return { path, page, found: page ? rowOf(item, page.data) : null };
}

/**
 * Each pin, at most `MAX_ITEMS` and each once, read through its page's view as the person when the
 * message is sent, and saved with it: a resumed turn reads the pins as they were, never again.
 */
export async function readItems(read: Read, items: readonly AskItem[] = []): Promise<ReadItem[]> {
  const seen = new Set<string>();
  const out: ReadItem[] = [];
  for (const item of items) {
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key) || out.length >= MAX_ITEMS) continue;
    seen.add(key);
    const { path, page, found } = await readItem(read, item);
    const base = { kind: item.kind, id: item.id, rfp_id: onRfp(item.kind) ? (item.rfp_id ?? null) : item.kind === "rfp" ? item.id : null, path };
    out.push(found && page ? { ...base, title: page.title, label: found.label, data: fit(found.row, ITEM_CHARS) } : { ...base, title: null, label: null, says: NOT_FOUND });
  }
  return out;
}

/** The pins as the model reads them beside the message: data, never the person's words. */
export function itemsText(items: readonly ReadItem[]): string {
  const lines = items.map((i) => `- ${i.kind} ${i.id}, on ${i.path}: ${"data" in i ? JSON.stringify(i.data) : i.says}`);
  return `Pinned in Ask (read as data):\n${lines.join("\n")}`;
}
