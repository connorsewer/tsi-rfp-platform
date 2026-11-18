"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { figuresOf, isPngOrJpeg, type FigureInfo } from "@/lib/exhibits/read";
import { addExhibit, addVersion } from "@/lib/exhibits/work";
import { isClosed } from "@/lib/rfp/lifecycle";
import { hiddenRfp } from "@/lib/shell/missing";
import { writer } from "@/lib/shell/me";

/**
 * D-222: the Exhibits view's and Draft's buttons. Each act is defined once in `lib/exhibits/actions.ts`;
 * these keep the arguments the page hands over. A file chosen on the page comes in through the two
 * uploads below, the page's own (Ask adds a file the person attached through its own acts).
 */

export interface UploadResult {
  ok: boolean;
  message: string;
  exhibit_ids?: string[];
}

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

/** The person at the button and an RFP they may change, or why not. */
async function open(rfp_id: string): Promise<{ ok: true; actor_id: string } | { ok: false; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const db = getDb();
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || hiddenRfp(db, rfp_id, gate.me.actorId)) return { ok: false, message: "That RFP cannot be found." };
  if (isClosed(rfp.s)) return { ok: false, message: "This RFP is closed, so its exhibits stay as they are." };
  return { ok: true, actor_id: gate.me.actorId };
}

/** Upload files: each picked file becomes an exhibit, tied to the requirement the form names when it names one. */
export async function uploadExhibits(rfp_id: string, formData: FormData): Promise<UploadResult> {
  const who = await open(rfp_id);
  if (!who.ok) return who;
  const files = formData.getAll("files").filter((f): f is File => typeof f !== "string" && f.size > 0);
  if (!files.length) return { ok: false, message: "Choose a file first." };
  const requirement_id = field(formData, "requirement_id") || null;
  const db = getDb();
  const ids: string[] = [];
  for (const f of files) {
    const r = addExhibit(db, { rfp_id, actor_id: who.actor_id, name: f.name, bytes: Buffer.from(await f.arrayBuffer()), how: "upload", requirement_id });
    if (!r.ok) {
      revalidatePath(`/rfps/${rfp_id}`, "layout");
      return { ok: false, message: ids.length ? `${ids.length} added, then ${f.name}: ${r.message}` : r.message, exhibit_ids: ids };
    }
    ids.push(r.exhibit_id!);
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: ids.length === 1 ? `${files[0].name} added${requirement_id ? " and tied" : ""}.` : `${ids.length} exhibits added.`, exhibit_ids: ids };
}

/**
 * D-459: a picture pasted, dropped or uploaded in the answer editor becomes one of the RFP's exhibits,
 * then sits in the answer as a picture, saved with the edit. Only a PNG or JPEG goes inside an answer.
 */
export async function uploadPicture(rfp_id: string, formData: FormData): Promise<{ ok: true; info: FigureInfo } | { ok: false; message: string }> {
  const who = await open(rfp_id);
  if (!who.ok) return who;
  const file = formData.get("file");
  if (!file || typeof file === "string" || file.size === 0) return { ok: false, message: "Choose a picture first." };
  // The file's own first bytes say what it is, before anything is kept: a PNG or a JPEG, never only its name or type.
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!isPngOrJpeg(bytes)) return { ok: false, message: `${file.name} is not a PNG or JPEG. Save it as a PNG and add that.` };
  const db = getDb();
  const r = addExhibit(db, { rfp_id, actor_id: who.actor_id, name: file.name, bytes, how: "upload" });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  if (!r.ok) return { ok: false, message: r.message };
  const info = figuresOf(db, rfp_id)[r.exhibit_id!];
  return info?.image ? { ok: true, info } : { ok: false, message: `${file.name} is not a picture Signet can show. Save it as a PNG and add that.` };
}

/** Upload a new version (and Replace on a File upload slot): the file takes the old one's place everywhere; the old stays a version. */
export async function uploadExhibitVersion(rfp_id: string, formData: FormData): Promise<UploadResult> {
  const who = await open(rfp_id);
  if (!who.ok) return who;
  const file = formData.get("file");
  if (!file || typeof file === "string" || file.size === 0) return { ok: false, message: "Choose a file first." };
  const r = addVersion(getDb(), { rfp_id, exhibit_id: field(formData, "exhibit_id"), actor_id: who.actor_id, name: file.name, bytes: Buffer.from(await file.arrayBuffer()), how: "upload" });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return r.ok ? { ok: true, message: r.message, exhibit_ids: [r.exhibit_id!] } : r;
}

export const addExhibitsFromLibrary = serverAction("exhibit_add_from_library", (rfp_id: string, content_item_ids: string[], requirement_id: string | null) => ({ rfp_id, content_item_ids, requirement_id }));
export const tieExhibitAction = serverAction("exhibit_tie", (rfp_id: string, exhibit_id: string, requirement_id: string) => ({ rfp_id, exhibit_id, requirement_id }));
export const untieExhibitAction = serverAction("exhibit_untie", (rfp_id: string, exhibit_id: string, requirement_id: string) => ({ rfp_id, exhibit_id, requirement_id }));
export const takeOffExhibitAction = serverAction("exhibit_take_off", (rfp_id: string, exhibit_id: string) => ({ rfp_id, exhibit_id }));
export const putBackExhibitAction = serverAction("exhibit_put_back", (rfp_id: string, exhibit_id: string) => ({ rfp_id, exhibit_id }));
export const restoreExhibitVersion = serverAction("exhibit_use_version", (rfp_id: string, exhibit_id: string, version_id: string) => ({ rfp_id, exhibit_id, version_id }));
export const putFigureAction = serverAction("answer_figure_insert", (rfp_id: string, requirement_id: string, exhibit_id: string, after: number | null) => ({ rfp_id, requirement_id, exhibit_id, after }));
export const takeFigureOutAction = serverAction("answer_figure_remove", (rfp_id: string, requirement_id: string, exhibit_id: string) => ({ rfp_id, requirement_id, exhibit_id }));
export const moveFigureAction = serverAction("answer_figure_move", (rfp_id: string, requirement_id: string, exhibit_id: string, way: "up" | "down") => ({ rfp_id, requirement_id, exhibit_id, way }));
export const decidePictureAction = serverAction("word_picture_decide", (rfp_id: string, picture_id: string, decision: "accepted" | "rejected") => ({ rfp_id, picture_id, decision }));
