import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses, currentResponse } from "@/lib/domain/latest-version";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { changeFigures, type EventActor, type FigureChange } from "@/lib/review/states";
import { labelFixer } from "@/lib/rfp/source-label";
import { figureAfter, figureIds, insertFigure, moveFigure, removeFigure, canMove } from "./figures";
import { exhibitRow, kindOf } from "./read";
import { exhibitName, requirementOf } from "./work";
import { exhibit_versions } from "@/lib/domain/schema";

/**
 * D-233. A graphic inside an answer: put in after a paragraph, taken out, or moved one block. Each
 * is the answer's next version with the words as they were (`changeFigures`), so its history,
 * diffs and Undo work as an edit's do. Only a picture (PNG or JPEG) goes inside an answer; any
 * exhibit can still be tied to it.
 */

export type FigureResult = { ok: true; message: string; exhibit_id: string; after?: number | null } | { ok: false; message: string };

/** Where a graphic sits: each answer on the RFP whose latest version shows it, and after how many paragraphs. */
export function answersUsing(db: Db, rfp_id: string, exhibit_id: string): Array<{ requirement_id: string; label: string; response_item_id: string; after: number }> {
  const fix = labelFixer(db, rfp_id);
  const out: Array<{ requirement_id: string; label: string; response_item_id: string; after: number; ordinal: number }> = [];
  for (const row of latestResponses(db, rfp_id).values()) {
    const after = row.response_text.includes(exhibit_id) ? figureAfter(row.response_text, exhibit_id) : null;
    if (after === null) continue;
    const r = db.select({ label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, row.requirement_id)).get();
    out.push({ requirement_id: row.requirement_id, label: fix(r?.label ?? null) ?? `#${(r?.ordinal ?? 0) + 1}`, response_item_id: row.response_item_id, after, ordinal: r?.ordinal ?? 0 });
  }
  return out.sort((a, b) => a.ordinal - b.ordinal).map(({ ordinal: _, ...a }) => a);
}

/** "3.17's answer", or "3.17's and 3.18's answers". */
export function answersWords(labels: string[]): string {
  const own = labels.map((l) => `${l}'s`);
  if (own.length <= 1) return `${own[0] ?? "no"} answer`;
  return `${own.slice(0, -1).join(", ")} and ${own.at(-1)} answers`;
}

/**
 * D-459: why one exhibit can't go inside this answer, or null. The one rule set for a picture in an
 * answer: Put a picture in, the editor's Picture and an edit save all hold it.
 */
function pictureRefusal(db: Db, rfp_id: string, req: { requirement_id: string; label: string }, exhibit_id: string): string | null {
  const e = exhibitRow(db, rfp_id, exhibit_id);
  if (!e || e.taken_off_at) return "That picture is not on this RFP any more. Reload and try again.";
  const name = exhibitName(db, e);
  const mime = db.select({ mime: exhibit_versions.mime }).from(exhibit_versions).where(eq(exhibit_versions.version_id, e.version_id)).get()?.mime ?? "";
  if (kindOf(mime) !== "image") return `${name} is not a picture. Only a PNG or JPEG goes inside an answer; tie it as an exhibit instead.`;
  const type = db.select({ t: requirements.response_type }).from(requirements).where(eq(requirements.requirement_id, req.requirement_id)).get()?.t;
  if (type === "file_upload") return `${req.label} takes a file, not words. Tie ${name} to it instead.`;
  return null;
}

/**
 * D-459: why an answer's new text can't be saved for its graphics, or null. A graphic the answer
 * already had stays as it is; each one new to it must be a picture on this RFP; each shows once.
 */
export function figuresRefusal(db: Db, input: { rfp_id: string; requirement_id: string; before: string; after: string }): string | null {
  const ids = figureIds(input.after);
  if (!ids.length) return null;
  const req = requirementOf(db, input.rfp_id, input.requirement_id);
  if (!req) return "That requirement is not on this RFP. Reload and try again.";
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) return "A picture can stand in an answer only once. Take out the second one and save again.";
  const had = new Set(figureIds(input.before));
  for (const id of ids) {
    if (had.has(id)) continue;
    const refused = pictureRefusal(db, input.rfp_id, req, id);
    if (refused) return refused;
  }
  return null;
}

/** The answer a graphic goes into, the exhibit, and its name; or why not. */
function target(db: Db, input: { rfp_id: string; requirement_id: string; exhibit_id: string }, putting: boolean) {
  const req = requirementOf(db, input.rfp_id, input.requirement_id);
  if (!req) return { ok: false as const, message: "That requirement is not on this RFP. Reload and try again." };
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e) return { ok: false as const, message: "That picture is not on this RFP any more. Reload and try again." };
  const name = exhibitName(db, e);
  if (putting) {
    const refused = pictureRefusal(db, input.rfp_id, req, input.exhibit_id);
    if (refused) return { ok: false as const, message: refused };
  }
  const answer = currentResponse(db, req.requirement_id);
  if (!answer) return { ok: false as const, message: `${req.label} has no answer yet. Draft or write it first.` };
  return { ok: true as const, req, name, answer };
}

function save(db: Db, t: { answer: { response_item_id: string } }, text: string, actor_id: string, change: FigureChange, by: EventActor) {
  const r = changeFigures(db, { response_item_id: t.answer.response_item_id, response_text: text, actor_id, change, ...by });
  return r.ok ? null : r.error;
}

/** Puts a graphic in an answer after paragraph `after` of its words (0 for before them all), or at the end when null. */
export function putFigure(db: Db, input: { rfp_id: string; requirement_id: string; exhibit_id: string; after: number | null; actor_id: string } & EventActor): FigureResult {
  const t = target(db, input, true);
  if (!t.ok) return t;
  if (figureIds(t.answer.response_text).includes(input.exhibit_id)) return { ok: false, message: `Nothing changed: ${t.name} is already in ${t.req.label}'s answer. Move it there instead.` };
  const failed = save(db, t, insertFigure(t.answer.response_text, input.exhibit_id, input.after), input.actor_id, { figure: "inserted", exhibit_id: input.exhibit_id, exhibit: t.name }, input);
  if (failed) return { ok: false, message: failed };
  return { ok: true, message: `${t.name} is in ${t.req.label}'s answer.`, exhibit_id: input.exhibit_id };
}

/** Takes a graphic out of an answer. `after` says where it stood, so Undo can put it back there. */
export function takeFigureOut(db: Db, input: { rfp_id: string; requirement_id: string; exhibit_id: string; actor_id: string } & EventActor): FigureResult {
  const t = target(db, input, false);
  if (!t.ok) return t;
  const after = figureAfter(t.answer.response_text, input.exhibit_id);
  if (after === null) return { ok: false, message: `Nothing changed: ${t.name} is not in ${t.req.label}'s answer.` };
  const failed = save(db, t, removeFigure(t.answer.response_text, input.exhibit_id), input.actor_id, { figure: "removed", exhibit_id: input.exhibit_id, exhibit: t.name }, input);
  if (failed) return { ok: false, message: failed };
  return { ok: true, message: `${t.name} taken out of ${t.req.label}'s answer.`, exhibit_id: input.exhibit_id, after };
}

/** Moves a graphic one block up or down in an answer, past the paragraph or graphic beside it. */
export function moveFigureIn(db: Db, input: { rfp_id: string; requirement_id: string; exhibit_id: string; way: "up" | "down"; actor_id: string } & EventActor): FigureResult {
  const t = target(db, input, false);
  if (!t.ok) return t;
  if (!figureIds(t.answer.response_text).includes(input.exhibit_id)) return { ok: false, message: `Nothing changed: ${t.name} is not in ${t.req.label}'s answer.` };
  if (!canMove(t.answer.response_text, input.exhibit_id, input.way)) return { ok: false, message: `Nothing changed: ${t.name} is already at the ${input.way === "up" ? "top" : "end"} of ${t.req.label}'s answer.` };
  const failed = save(db, t, moveFigure(t.answer.response_text, input.exhibit_id, input.way), input.actor_id, { figure: "moved", exhibit_id: input.exhibit_id, exhibit: t.name }, input);
  if (failed) return { ok: false, message: failed };
  return { ok: true, message: `${t.name} moved ${input.way} in ${t.req.label}'s answer.`, exhibit_id: input.exhibit_id };
}

/** Takes a graphic out of every answer that shows it, each as a new version. Returns the places, for putting it back. */
export function takeOutOfAnswers(db: Db, input: { rfp_id: string; exhibit_id: string; actor_id: string }): { places: Array<{ requirement_id: string; after: number }>; labels: string[] } {
  const places: Array<{ requirement_id: string; after: number }> = [];
  const labels: string[] = [];
  for (const a of answersUsing(db, input.rfp_id, input.exhibit_id)) {
    const r = takeFigureOut(db, { ...input, requirement_id: a.requirement_id });
    if (!r.ok) continue;
    places.push({ requirement_id: a.requirement_id, after: a.after });
    labels.push(a.label);
  }
  return { places, labels };
}

/** The answers the last take-off took a graphic out of, so putting it back puts it in them again. */
export function placesTakenOut(db: Db, exhibit_id: string): Array<{ requirement_id: string; after: number }> {
  const e = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, exhibit_id), eq(workflow_events.event_type, "exhibit.taken_off")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const places = (e?.metadata as { answers?: unknown } | null)?.answers;
  return Array.isArray(places) ? places.filter((p): p is { requirement_id: string; after: number } => typeof p?.requirement_id === "string" && typeof p?.after === "number") : [];
}
