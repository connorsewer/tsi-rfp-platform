import type { Principal } from "@/lib/actions/principal";
import { PLAN_STATUS_WORDS } from "@/lib/decide/task-status";
import type { Db } from "@/lib/domain/db";
import { trustLabel } from "@/lib/library/labels";
import { STAGES } from "@/lib/rfp/stages";
import { clipAtWord } from "@/lib/text/clip";
import { NOT_FOUND, readItem, type AskItem } from "./items";
import { scrub } from "./store";
import type { UntrustedSource } from "./untrusted";
import { turnMemo } from "./view";
import { readView, VIEWS } from "./views";

/**
 * R2 touch (section 3b): what a tray chip previews on hover or focus. The record is read through
 * its page's own view, as the person, the way a sent message reads it (`readItem`), so roles,
 * practice RFPs and outside marking need no rule of their own; an item the person can't see, a
 * forged id and one on another RFP all read as `NOT_FOUND`. Select-only: no turn, event, spend or
 * conversation mark. Only a few named fields leave the server, shaped here per kind, and they pass
 * through the same `scrub` as a turn, so no review-link token or key rides in one (overnight O1).
 */

/** A line under the record's name: words, a planned day, or a deadline in its own zone. Dates are formatted in the panel, in the person's zone. */
export type PreviewField = { label: string; text: string } | { label: string; day: string } | { label: string; deadline: string; zone: string | null };

/** The record's own words, when it has some, marked when they came from outside TSI. */
export interface PreviewWords {
  text: string;
  outside?: UntrustedSource;
}

export type ItemPreview = { found: true; label: string; page: string; fields: PreviewField[]; words?: PreviewWords } | { found: false; says: string };

/** About three lines of a record's words in a 288 px card. */
export const PREVIEW_CHARS = 240;

type Row = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** A view's words: plain, or `outside()`'s labelled shape. */
function wordsOf(v: unknown): PreviewWords | undefined {
  const plain = str(v);
  if (plain) return { text: clipAtWord(plain.replace(/\s+/g, " ").trim(), PREVIEW_CHARS) };
  const o = v as { untrusted?: unknown; source?: unknown; text?: unknown } | null;
  if (o && o.untrusted === true && typeof o.source === "string" && str(o.text)) return { text: clipAtWord(String(o.text).replace(/\s+/g, " ").trim(), PREVIEW_CHARS), outside: o.source as UntrustedSource };
  return undefined;
}

const text = (label: string, v: unknown): PreviewField[] => (str(v) ? [{ label, text: v as string }] : []);
const day = (label: string, v: unknown): PreviewField[] => (str(v) ? [{ label, day: v as string }] : []);
const status = (v: unknown): PreviewField[] => (str(v) ? [{ label: "Status", text: PLAN_STATUS_WORDS[v as keyof typeof PLAN_STATUS_WORDS] ?? "Other" }] : []);

/** The fields a kind's card shows, from its row as `readItem` keeps it. */
function shape(item: AskItem, row: Row): { fields: PreviewField[]; words?: PreviewWords } {
  switch (item.kind) {
    case "task":
      return { fields: [...text("Owner", row.owner), ...day("Due", row.due), ...status(row.status)] };
    case "milestone":
      return { fields: [...text("Owner", row.owner), ...day("Planned", row.planned), ...status(row.status)] };
    case "question": {
      const q = (row.question ?? {}) as Row;
      return { fields: text("Owner", q.owner), words: wordsOf(q.text) };
    }
    case "library": {
      const trust = str((row.trust as Row | undefined)?.status);
      return {
        fields: [...(trust ? [{ label: "Trust", text: trustLabel(trust) }] : []), ...text("Owner", row.owner), ...(typeof row.version === "number" ? [{ label: "Version", text: String(row.version) }] : [])],
        words: wordsOf(row.text),
      };
    }
    case "finding":
      return { fields: [...text("Where", row.where), ...day("Noticed", row.at)], words: wordsOf(row.finding) };
    case "rfp": {
      const rfp = (row.rfp ?? {}) as Row;
      const stage = STAGES.find((s) => s.key === row.stage)?.label;
      return {
        fields: [
          ...text("Issuer", rfp.issuer),
          ...(stage ? [{ label: "Stage", text: stage }] : []),
          ...(str(rfp.due) ? [{ label: "Due", deadline: rfp.due as string, zone: str(rfp.time_zone) }] : []),
          ...text("Owner", row.owner),
        ],
      };
    }
  }
}

/** One pinned record's preview, read as the person. A kind not on an RFP that names one, or an RFP pin naming another RFP, is not found (overnight O2). */
export async function previewItem(db: Db, person: Principal, item: AskItem): Promise<ItemPreview> {
  const elsewhere = (item.kind === "library" && !!item.rfp_id) || (item.kind === "rfp" && !!item.rfp_id && item.rfp_id !== item.id);
  if (elsewhere) return { found: false, says: NOT_FOUND };
  const memo = turnMemo();
  const { page, found } = await readItem((path) => readView(db, person, path, VIEWS, memo), item);
  if (!page || !found?.label) return { found: false, says: NOT_FOUND };
  const { fields, words } = shape(item, (found.row ?? {}) as Row);
  const where = page.rfp && item.kind !== "rfp" ? `${page.rfp.name} · ${page.title}` : page.title;
  // A question's row names it by its number alone; the card names it as its chip and its pill do.
  const label = item.kind === "question" ? `Question ${found.label}` : found.label;
  return scrub({ found: true, label, page: where, fields, ...(words ? { words } : {}) });
}
