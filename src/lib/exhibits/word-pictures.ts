import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, asc, eq, inArray } from "drizzle-orm";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { document_imports, exhibit_versions, rfp_exhibits, rfp_opportunities, word_pictures } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { labelFixer } from "@/lib/rfp/source-label";
import { closedRefusal } from "@/lib/actions/refusals";
import { figureIds } from "./figures";
import { putFigure, takeFigureOut } from "./figure-work";
import { exhibitRow, kindOf } from "./read";
import { addExhibit, addVersion, exhibitName, requirementOf } from "./work";

/**
 * D-233. Justine's new versions: the pictures an uploaded Word copy carries in an answer's box,
 * compared by sha256 with the graphics the answer had when the copy was made. Each difference waits on
 * the Changes from Word page beside the words, and nothing changes until a person decides it:
 *  - a different picture where a graphic sits: "New version of …", Accept (a new version, used
 *    everywhere the graphic is) or Keep version N;
 *  - a new picture: "New graphic in the answer", Accept (the file joins the RFP and the answer) or Leave out;
 *  - a graphic gone from the box: "Graphic taken out", Accept or Keep it.
 * Ask never decides one; the page's person does.
 */

export type WordPictureRow = typeof word_pictures.$inferSelect;

export interface FilePicture {
  exhibit_id: string | null;
  media: string;
  sha256: string;
  after: number;
  name: string | null;
}

/** Every sha256 an exhibit has had, so a copy made before its newest version still reads as the same picture. */
function shasOf(db: Db, ids: readonly string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (!ids.length) return out;
  for (const v of db.select({ exhibit_id: exhibit_versions.exhibit_id, sha256: exhibit_versions.sha256 }).from(exhibit_versions).where(inArray(exhibit_versions.exhibit_id, [...ids])).all()) {
    out.set(v.exhibit_id, (out.get(v.exhibit_id) ?? new Set()).add(v.sha256));
  }
  return out;
}

/** The picture rows one answer's box calls for, against the graphics its base version had. Rows already raised for the same picture are left out. */
export function picturesToDecide(
  db: Db,
  input: { rfp_id: string; requirement_id: string; base_text: string; base_version: number; pictures: readonly FilePicture[] },
): Array<Omit<WordPictureRow, "picture_id" | "document_import_id" | "decision" | "decided_by" | "decided_at" | "result" | "created_at">> {
  const had = figureIds(input.base_text).filter((id) => exhibitRow(db, input.rfp_id, id));
  const shas = shasOf(db, had);
  const matched = new Set<string>();
  const rows: ReturnType<typeof picturesToDecide> = [];
  const base = { rfp_id: input.rfp_id, requirement_id: input.requirement_id, base_version: input.base_version };
  for (const p of input.pictures) {
    // The graphic the picture is: the one its alt text names, else the one whose picture it is.
    const named = p.exhibit_id && had.includes(p.exhibit_id) && !matched.has(p.exhibit_id) ? p.exhibit_id : null;
    const same = had.find((id) => !matched.has(id) && shas.get(id)?.has(p.sha256));
    const id = named ?? same ?? null;
    if (id) matched.add(id);
    if (id && shas.get(id)?.has(p.sha256)) continue;
    if (id) rows.push({ ...base, kind: "new_version", exhibit_id: id, after: null, media: p.media, name: p.name, sha256: p.sha256 });
    else rows.push({ ...base, kind: "new_graphic", exhibit_id: null, after: p.after, media: p.media, name: p.name, sha256: p.sha256 });
  }
  for (const id of had) if (!matched.has(id)) rows.push({ ...base, kind: "taken_out", exhibit_id: id, after: null, media: null, name: null, sha256: null });
  // The same file uploaded twice doesn't list the same picture again.
  const before = db.select().from(word_pictures).where(eq(word_pictures.requirement_id, input.requirement_id)).all();
  return rows.filter((r) => !before.some((b) => b.kind === r.kind && b.exhibit_id === r.exhibit_id && b.sha256 === r.sha256 && (r.kind !== "taken_out" || b.base_version === r.base_version)));
}

export function recordPictures(db: Db, document_import_id: string, rows: ReturnType<typeof picturesToDecide>, now: Date) {
  for (const r of rows) db.insert(word_pictures).values({ ...r, picture_id: randomUUID(), document_import_id, created_at: now.toISOString() }).run();
}

/** A picture row as the Changes from Word page shows it. */
export interface PictureView {
  picture_id: string;
  requirement_id: string;
  label: string;
  kind: WordPictureRow["kind"];
  decision: WordPictureRow["decision"];
  exhibit_id: string | null;
  /** The graphic's name and the version in use now, when the row is about one. */
  exhibit: { name: string; version_id: string; n: number } | null;
  name: string | null;
  result: string | null;
}

export function picturesOf(db: Db, document_import_id: string): PictureView[] {
  const rows = db.select().from(word_pictures).where(eq(word_pictures.document_import_id, document_import_id)).orderBy(asc(word_pictures.created_at), asc(word_pictures.picture_id)).all();
  // One label repair per RFP, not one per picture (D-587: it reads every row's file).
  const fixers = new Map<string, ReturnType<typeof labelFixer>>();
  const fixOf = (rfp_id: string) => fixers.get(rfp_id) ?? fixers.set(rfp_id, labelFixer(db, rfp_id)).get(rfp_id)!;
  return rows.map((r) => {
    const e = r.exhibit_id ? exhibitRow(db, r.rfp_id, r.exhibit_id) : undefined;
    const v = e ? db.select().from(exhibit_versions).where(eq(exhibit_versions.version_id, e.version_id)).get() : undefined;
    return {
      picture_id: r.picture_id,
      requirement_id: r.requirement_id,
      label: requirementOf(db, r.rfp_id, r.requirement_id, fixOf(r.rfp_id))?.label ?? "an answer",
      kind: r.kind,
      decision: r.decision,
      exhibit_id: r.exhibit_id,
      exhibit: v ? { name: v.name, version_id: v.version_id, n: v.n } : null,
      name: r.name,
      result: r.result,
    };
  });
}

/** The picture's bytes, from the uploaded file kept beside the RFP's exports; null when it is gone. */
export async function pictureBytes(db: Db, row: Pick<WordPictureRow, "document_import_id" | "media">): Promise<{ bytes: Buffer; mime: string; ext: string } | null> {
  if (!row.media) return null;
  const imp = db.select({ file_path: document_imports.file_path }).from(document_imports).where(eq(document_imports.document_import_id, row.document_import_id)).get();
  if (!imp) return null;
  try {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.resolve(process.cwd(), imp.file_path)));
    const bytes = await zip.file(row.media)?.async("nodebuffer");
    if (!bytes) return null;
    const ext = path.extname(row.media).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "application/octet-stream";
    return { bytes, mime, ext: ext === ".jpeg" ? ".jpg" : ext };
  } catch {
    return null;
  }
}

export type PictureDecision = { ok: true; message: string } | { ok: false; message: string };

/**
 * A person's decision on one picture row. Accepting does what the row says, under their name, through
 * the same acts the page's buttons run; keeping leaves the answer and the graphic as they are.
 */
export async function decideWordPicture(db: Db, input: { picture_id: string; rfp_id: string; decision: "accepted" | "rejected"; actor_id: string }): Promise<PictureDecision> {
  const first = db.select().from(word_pictures).where(eq(word_pictures.picture_id, input.picture_id)).get();
  if (!first || first.rfp_id !== input.rfp_id) return { ok: false, message: "That picture is not on this RFP's upload any more. Reload and try again." };
  // The picture's bytes are read before the row is checked: from that check to its decision nothing
  // else waits, so two presses (or Accept all and a row's Accept) can't both pass it (Code, #670).
  const picture = input.decision === "accepted" && first.kind !== "taken_out" && first.decision === "pending" ? await pictureBytes(db, first) : null;
  const row = db.select().from(word_pictures).where(eq(word_pictures.picture_id, input.picture_id)).get()!;
  if (row.decision !== "pending") return { ok: false, message: `This picture was already ${row.decision}.` };
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, row.rfp_id)).get();
  if (rfp && isClosed(rfp.s)) return { ok: false, message: closedRefusal(rfp.s).message };
  const label = requirementOf(db, row.rfp_id, row.requirement_id)?.label ?? "the answer";
  const decided = (result: string | null) =>
    db.update(word_pictures).set({ decision: input.decision, decided_by: input.actor_id, decided_at: new Date().toISOString(), result }).where(eq(word_pictures.picture_id, row.picture_id)).run();

  if (input.decision === "rejected") {
    decided(null);
    const e = row.exhibit_id ? exhibitRow(db, row.rfp_id, row.exhibit_id) : undefined;
    const name = e ? exhibitName(db, e) : "the picture";
    if (row.kind === "new_version") {
      const n = e ? db.select({ n: exhibit_versions.n }).from(exhibit_versions).where(eq(exhibit_versions.version_id, e.version_id)).get()?.n : undefined;
      return { ok: true, message: `Kept version ${n ?? "in use"} of ${name}.` };
    }
    return { ok: true, message: row.kind === "taken_out" ? `${name} stays in ${label}'s answer.` : `The new picture is left out of ${label}'s answer.` };
  }

  if (row.kind === "taken_out") {
    const r = takeFigureOut(db, { rfp_id: row.rfp_id, requirement_id: row.requirement_id, exhibit_id: row.exhibit_id ?? "", actor_id: input.actor_id });
    if (!r.ok) return r;
    decided("taken_out");
    return { ok: true, message: r.message };
  }
  const file = picture;
  if (!file || kindOf(file.mime) !== "image") return { ok: false, message: "That picture cannot be read from the uploaded file any more. Upload the copy again." };
  if (row.kind === "new_version") {
    const e = exhibitRow(db, row.rfp_id, row.exhibit_id ?? "");
    if (!e || e.taken_off_at) return { ok: false, message: "That picture is not on this RFP any more, so there is nothing to give a new version." };
    const name = exhibitName(db, e);
    const stem = name.replace(/\.[a-z0-9]{1,5}$/i, "");
    const r = addVersion(db, { rfp_id: row.rfp_id, exhibit_id: e.exhibit_id, actor_id: input.actor_id, name: `${stem}${file.ext}`, bytes: file.bytes, how: "word_import" });
    if (!r.ok) return r;
    decided(String(db.select({ v: rfp_exhibits.version_id }).from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, e.exhibit_id)).get()?.v ?? ""));
    return r;
  }
  // A new picture: it joins the RFP's exhibits, untied, and goes in the answer where it stood in the file.
  const name = `${label} picture${file.ext}`;
  const added = addExhibit(db, { rfp_id: row.rfp_id, actor_id: input.actor_id, name: row.name && /\.(png|jpe?g)$/i.test(row.name) ? row.name : name, bytes: file.bytes, how: "word_import" });
  if (!added.ok || !added.exhibit_id) return added.ok ? { ok: false, message: "The picture could not be added." } : added;
  const put = putFigure(db, { rfp_id: row.rfp_id, requirement_id: row.requirement_id, exhibit_id: added.exhibit_id, after: row.after, actor_id: input.actor_id });
  if (!put.ok) return put;
  decided(added.exhibit_id);
  return { ok: true, message: put.message };
}

/** The pictures still waiting on an upload, for its line and Accept all. */
export const pendingPictures = (db: Db, document_import_id: string) =>
  db.select({ id: word_pictures.picture_id }).from(word_pictures).where(and(eq(word_pictures.document_import_id, document_import_id), eq(word_pictures.decision, "pending"))).all().length;
