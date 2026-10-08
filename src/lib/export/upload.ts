import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { content_item_versions, content_items, document_import_changes, document_imports, requirements, response_items, workflow_events } from "@/lib/domain/schema";
import { editContentItem } from "@/lib/library/edit";
import { editResponse, writeResponse } from "@/lib/review/states";
import { parseBlocks, spansToMd, type Span } from "@/lib/text/rich";
import { normalizeText, parseTag, restoreMarkers, textForMode, type Tag } from "./word-tags";
import { checkZip, ROUND_TRIP_LIMITS } from "@/lib/ingest/zip-guard";

/**
 * An edited Word document coming back. Each tagged content control is read as it would
 * print with every tracked change accepted, compared with the version it was exported
 * from, and kept as a proposed change when the words differ. Nothing changes an answer
 * or an entry until a person accepts it; accepting writes the next version, so the
 * history keeps the words from before the document came back.
 */

export interface ReadItem {
  tag: Tag;
  text: string;
  /** Authors of tracked insertions and deletions inside the control. */
  authors: string[];
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

type XNode = { nodeType: number; nodeName: string; localName?: string | null; namespaceURI?: string | null; childNodes: ArrayLike<XNode>; parentNode?: XNode | null; nextSibling?: XNode | null; getAttributeNS?(ns: string, n: string): string; getAttribute?(n: string): string | null; data?: string };

const isW = (n: XNode, name: string) => n.nodeType === 1 && n.localName === name && n.namespaceURI === W;
const attr = (n: XNode, name: string) => n.getAttributeNS?.(W, name) || n.getAttribute?.(`w:${name}`) || "";
const children = (n: XNode) => Array.from(n.childNodes);

/**
 * Paragraph text with tracked changes accepted: insertions in, deletions and field codes out.
 * D-060: a run set in bold or italic comes back as **bold** or *italic*, the marks word.ts wrote.
 */
function paragraphText(p: XNode, authors: Set<string>): string {
  const spans: Span[] = [];
  const on = (rPr: XNode | undefined, name: string) => {
    const el = rPr && children(rPr).find((c) => isW(c, name));
    return !!el && !["0", "false", "none"].includes(attr(el, "val"));
  };
  const walk = (n: XNode, marks: Omit<Span, "text">) => {
    for (const c of children(n)) {
      if (c.nodeType !== 1) continue;
      if (isW(c, "ins") || isW(c, "del")) {
        const who = attr(c, "author");
        if (who) authors.add(who);
      }
      if (isW(c, "del") || isW(c, "delText") || isW(c, "instrText") || isW(c, "pPr") || isW(c, "rPr")) continue;
      if (isW(c, "r")) {
        const rPr = children(c).find((x) => isW(x, "rPr"));
        walk(c, { bold: on(rPr, "b"), italic: on(rPr, "i") });
      } else if (isW(c, "t")) spans.push({ text: children(c).map((t) => t.data ?? "").join(""), ...marks });
      else if (isW(c, "tab")) spans.push({ text: "\t", ...marks });
      else if (isW(c, "br") || isW(c, "cr")) spans.push({ text: "\n" });
      else walk(c, marks);
    }
  };
  walk(p, {});
  return spansToMd(spans);
}

/** Every `w:p` under a node in order, including those inside a table or a nested control. */
function paragraphs(n: XNode, acc: XNode[] = []): XNode[] {
  for (const c of children(n)) {
    if (isW(c, "p")) acc.push(c);
    else if (c.nodeType === 1) paragraphs(c, acc);
  }
  return acc;
}

/**
 * D-176: a paragraph Word shows as a list line. The branded proposal writes bullets in the
 * template's bullet styles (no typed "• ") and numbered lines as typed "1. " with a hanging
 * indent; a person may also turn lines into Word's own bullets. Each comes back as the app's
 * list line, two spaces of indent per level, so the answer reads as it was written.
 */
function listLine(p: XNode, text: string): { line: string; depth: number; ordered: boolean } | null {
  const pPr = children(p).find((c) => isW(c, "pPr"));
  const props = pPr ? children(pPr) : [];
  const style = attr(props.find((c) => isW(c, "pStyle")) ?? p, "val");
  const numPr = props.find((c) => isW(c, "numPr"));
  const ind = props.find((c) => isW(c, "ind"));
  const left = Number(attr(ind ?? p, "left") || attr(ind ?? p, "start") || 0);
  const hanging = Number(attr(ind ?? p, "hanging") || 0);
  const typed = /^\d{1,3}[.)][ \t]/.test(text);
  if (typed && hanging > 0) {
    const depth = Math.max(0, Math.round(left / 360) - 1);
    return { line: `${"  ".repeat(depth)}${text}`, depth, ordered: true };
  }
  const bulletStyle = /bullet/i.test(style);
  if (!bulletStyle && !numPr) return null;
  const ilvl = numPr ? Number(attr(children(numPr).find((c) => isW(c, "ilvl")) ?? p, "val") || 0) : 0;
  const styleDepth = Number(/(\d)(?:\D*)$/.exec(style)?.[1] ?? 1) - 1;
  const depth = Math.max(ilvl, bulletStyle ? styleDepth : 0, 0);
  return { line: `${"  ".repeat(depth)}${typed || /^[•-][ \t]/.test(text) ? text : `• ${text}`}`, depth, ordered: typed };
}

/**
 * The words of a control's paragraphs: a blank line between paragraphs, one line break inside a
 * list. A top-level line of the other kind (numbers after bullets) starts a new list.
 */
function controlText(content: XNode, authors: Set<string>): string {
  let out = "";
  let run: boolean | null = null;
  for (const p of paragraphs(content)) {
    const words = paragraphText(p, authors);
    const list = words.trim() ? listLine(p, words) : null;
    const joins = list !== null && run !== null && (list.depth > 0 || list.ordered === run);
    if (out) out += joins ? "\n" : "\n\n";
    out += list?.line ?? words;
    run = list === null ? null : list.depth === 0 ? list.ordered : run;
  }
  return out;
}

/** D-176: the same answer whether lists sit after a blank line or a single one, "- " or "• ". */
export function sameAnswer(uploaded: string, base: string): boolean {
  const a = normalizeText(uploaded);
  if (a === base) return true;
  const shape = (t: string) => JSON.stringify(parseBlocks(t.replace(/^( *)-([ \t])/gm, "$1•$2")));
  return shape(a) === shape(base);
}

/**
 * DT-5: Word can collapse an empty box into a zero-width control inside a paragraph, and
 * what a person then types lands right after it. When the box itself is empty, the words
 * that follow it in the same paragraph, up to any next box, are its answer.
 */
function typedBeside(sdt: XNode, authors: Set<string>): string {
  const rest: XNode[] = [];
  for (let n = sdt.nextSibling; n && !isW(n, "sdt"); n = n.nextSibling) rest.push(n);
  return paragraphText({ nodeType: 1, nodeName: "w:p", childNodes: rest }, authors);
}

/** Reads the tagged controls out of a .docx. Controls without a TSI tag are ignored. */
export async function readTaggedDocx(buffer: Buffer): Promise<{ items: ReadItem[]; unknownTags: number }> {
  // D-054: measured before JSZip unpacks it; a zip bomb would otherwise take the process down.
  checkZip(buffer, ROUND_TRIP_LIMITS, "This Word file");
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error("That file isn't a Word document (.docx).");
  }
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) throw new Error("That file isn't a Word document (.docx).");
  const doc = new DOMParser().parseFromString(xml, "text/xml") as unknown as { getElementsByTagNameNS(ns: string, n: string): ArrayLike<XNode> };
  const items: ReadItem[] = [];
  let unknownTags = 0;
  const seen = new Set<string>();
  for (const sdt of Array.from(doc.getElementsByTagNameNS(W, "sdt"))) {
    const pr = children(sdt).find((c) => isW(c, "sdtPr"));
    const tagNode = pr && children(pr).find((c) => isW(c, "tag"));
    const value = tagNode ? attr(tagNode, "val") : "";
    if (!value.startsWith("tsi:")) continue;
    const tag = parseTag(value);
    if (!tag) {
      unknownTags++;
      continue;
    }
    // A control copied inside the document keeps its tag; the first one is the answer.
    const key = `${tag.target_type}:${tag.target_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const content = children(sdt).find((c) => isW(c, "sdtContent"));
    const authors = new Set<string>();
    // A box still showing its placeholder words (word-tags.ts) is empty.
    const showing = !!pr && children(pr).some((c) => isW(c, "showingPlcHdr"));
    const text =
      showing || !content
        ? ""
        : isW(sdt.parentNode ?? sdt, "p")
          ? paragraphText(content, authors) || typedBeside(sdt, authors)
          : controlText(content, authors);
    items.push({ tag, text: normalizeText(text), authors: [...authors] });
  }
  return { items, unknownTags };
}

export type UploadResult =
  | { ok: true; document_import_id: string; found: number; unchanged: number; changed: number; unknown: number }
  | { ok: false; message: string };

const latestAnswer = (db: Db, requirement_id: string) =>
  db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(desc(response_items.version)).get();

function libraryText(db: Db, content_item_id: string, version: number): string | null {
  const v = db
    .select({ body: content_item_versions.body })
    .from(content_item_versions)
    .where(and(eq(content_item_versions.content_item_id, content_item_id), eq(content_item_versions.version, version)))
    .get();
  if (v) return v.body;
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  return item && item.version === version ? item.content_text_or_reference : null;
}

/**
 * Stores the file, reads it, and records one proposed change per edited item. `rfp_id`
 * scopes an RFP upload: answers from another RFP are counted as unknown, not applied.
 */
export async function importEditedDocument(
  db: Db,
  input: { rfp_id: string | null; file_name: string; buffer: Buffer; actor_id: string; now?: Date },
): Promise<UploadResult> {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to upload the document." };
  let read: Awaited<ReturnType<typeof readTaggedDocx>>;
  try {
    read = await readTaggedDocx(input.buffer);
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  if (read.items.length === 0) {
    return { ok: false, message: "No answers from this app were found in that file. Upload a copy that was downloaded from here; a file that was retyped or pasted into a new document loses the markers." };
  }

  let unknown = read.unknownTags;
  let unchanged = 0;
  const proposals: Array<typeof document_import_changes.$inferInsert> = [];
  // DT-5: the same file uploaded twice, or a second copy with the same edit, listed every change
  // again. Words an earlier upload already proposed for the same item count as unchanged.
  const seen = (target_id: string, uploaded: string) =>
    db
      .select({ id: document_import_changes.document_import_change_id })
      .from(document_import_changes)
      .where(and(eq(document_import_changes.target_id, target_id), eq(document_import_changes.uploaded_text, uploaded)))
      .limit(1)
      .all().length > 0;
  for (const item of read.items) {
    if (item.tag.target_type === "response_item") {
      const req = db.select().from(requirements).where(eq(requirements.requirement_id, item.tag.target_id)).get();
      if (!req || (input.rfp_id && req.rfp_id !== input.rfp_id)) {
        unknown++;
        continue;
      }
      const base = item.tag.version
        ? db.select().from(response_items).where(and(eq(response_items.requirement_id, req.requirement_id), eq(response_items.version, item.tag.version))).get()
        : null;
      if (item.tag.version && !base) {
        unknown++;
        continue;
      }
      const baseWords = base?.response_text ?? "";
      if (sameAnswer(item.text, textForMode(baseWords, item.tag.mode))) {
        unchanged++;
        continue;
      }
      const uploaded = item.tag.mode === "w" ? restoreMarkers(item.text, baseWords) : item.text;
      if (seen(req.requirement_id, uploaded)) {
        unchanged++;
        continue;
      }
      proposals.push({
        document_import_id: "",
        target_type: "response_item",
        target_id: req.requirement_id,
        base_version: item.tag.version,
        base_text: baseWords,
        current_version: latestAnswer(db, req.requirement_id)?.version ?? 0,
        uploaded_text: uploaded,
        authors: item.authors,
      });
    } else {
      const item_ = db.select().from(content_items).where(eq(content_items.content_item_id, item.tag.target_id)).get();
      const baseWords = item_ ? libraryText(db, item_.content_item_id, item.tag.version) : null;
      if (!item_ || baseWords === null) {
        unknown++;
        continue;
      }
      if (sameAnswer(item.text, textForMode(baseWords, item.tag.mode))) {
        unchanged++;
        continue;
      }
      const uploaded = item.tag.mode === "w" ? restoreMarkers(item.text, baseWords) : item.text;
      if (seen(item_.content_item_id, uploaded)) {
        unchanged++;
        continue;
      }
      proposals.push({
        document_import_id: "",
        target_type: "content_item",
        target_id: item_.content_item_id,
        base_version: item.tag.version,
        base_text: baseWords,
        current_version: item_.version,
        uploaded_text: uploaded,
        authors: item.authors,
      });
    }
  }

  // The file is kept as uploaded, next to the RFP's exports, so the record points at real bytes.
  const now = input.now ?? new Date();
  const checksum = createHash("sha256").update(input.buffer).digest("hex");
  const dir = path.join(process.cwd(), "data", "uploads", input.rfp_id ?? "library");
  fs.mkdirSync(dir, { recursive: true });
  const safe = path.basename(input.file_name).replace(/[^\w.\- ()]+/g, "_").slice(-120) || "upload.docx";
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-${safe}`);
  fs.writeFileSync(file, input.buffer);

  const summary = { found: read.items.length, unchanged, changed: proposals.length, unknown };
  const row = db.transaction((tx) => {
    const imp = tx
      .insert(document_imports)
      .values({ rfp_id: input.rfp_id, file_name: path.basename(input.file_name), file_path: path.relative(process.cwd(), file), checksum, uploaded_by: input.actor_id, uploaded_at: now.toISOString(), summary })
      .returning()
      .get();
    for (const p of proposals) tx.insert(document_import_changes).values({ ...p, document_import_id: imp.document_import_id }).run();
    tx.insert(workflow_events)
      .values({
        correlation_id: `import-${imp.document_import_id}`,
        rfp_id: input.rfp_id,
        event_type: "document_import.uploaded",
        actor_type: "user",
        actor_id: input.actor_id,
        related_object_type: "document_import",
        related_object_id: imp.document_import_id,
        metadata: { file_name: imp.file_name, checksum, ...summary },
      })
      .run();
    return imp;
  });
  return { ok: true, document_import_id: row.document_import_id, ...summary };
}

export type DecideResult = { ok: true; message: string; version: number | null } | { ok: false; message: string };

/**
 * Accept or reject one proposed change. Accepting writes the next version on top of
 * whatever is latest now, so an edit made in the app since the export is kept in the
 * history rather than lost; the review page shows both before anyone accepts.
 */
export function decideChange(db: Db, input: { change_id: string; decision: "accepted" | "rejected"; actor_id: string; note?: string }): DecideResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to decide." };
  const change = db.select().from(document_import_changes).where(eq(document_import_changes.document_import_change_id, input.change_id)).get();
  if (!change) return { ok: false, message: "No such change." };
  if (change.decision !== "pending") return { ok: false, message: `This change was already ${change.decision}.` };
  const imp = db.select().from(document_imports).where(eq(document_imports.document_import_id, change.document_import_id)).get()!;

  let version: number | null = null;
  if (input.decision === "accepted") {
    if (change.target_type === "response_item") {
      const latest = latestAnswer(db, change.target_id);
      const req = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, change.target_id)).get();
      const r = latest
        ? editResponse(db, { response_item_id: latest.response_item_id, response_text: change.uploaded_text, actor_id: input.actor_id })
        : writeResponse(db, { rfp_id: req?.rfp_id ?? "", requirement_id: change.target_id, response_text: change.uploaded_text, actor_id: input.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      version = r.response_item.version;
    } else {
      const r = editContentItem(db, {
        content_item_id: change.target_id,
        body: change.uploaded_text,
        actor_id: input.actor_id,
        via: "document_import",
        note: [`From ${imp.file_name}`, change.authors.length ? `tracked by ${change.authors.join(", ")}` : null].filter(Boolean).join(", "),
        related_object_id: imp.document_import_id,
      });
      if (!r.ok) return { ok: false, message: r.message };
      version = r.version;
    }
  }

  const at = new Date().toISOString();
  db.update(document_import_changes)
    .set({ decision: input.decision, decided_by: input.actor_id, decided_at: at, result_version: version, note: input.note?.trim() || null })
    .where(eq(document_import_changes.document_import_change_id, change.document_import_change_id))
    .run();
  db.insert(workflow_events)
    .values({
      correlation_id: `import-${imp.document_import_id}`,
      rfp_id: imp.rfp_id,
      event_type: input.decision === "accepted" ? "document_import.change_accepted" : "document_import.change_rejected",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: "pending",
      new_state: input.decision,
      reason: input.note?.trim() || null,
      related_object_type: change.target_type,
      related_object_id: change.target_id,
      metadata: { document_import_id: imp.document_import_id, file_name: imp.file_name, base_version: change.base_version, result_version: version, authors: change.authors },
    })
    .run();
  return { ok: true, message: input.decision === "accepted" ? `Accepted as version ${version}.` : "Rejected. The answer stays as it was.", version };
}

/** One upload with its proposed changes, for the review page. */
export function documentImport(db: Db, document_import_id: string) {
  const imp = db.select().from(document_imports).where(eq(document_imports.document_import_id, document_import_id)).get();
  if (!imp) return null;
  const changes = db.select().from(document_import_changes).where(eq(document_import_changes.document_import_id, document_import_id)).orderBy(sql`rowid`).all();
  return { import: imp, changes };
}

/** Uploads for an RFP (or the library, with null), newest first, with how many changes still wait. */
export function documentImportsFor(db: Db, rfp_id: string | null) {
  const imports = db
    .select()
    .from(document_imports)
    .where(rfp_id ? eq(document_imports.rfp_id, rfp_id) : isNull(document_imports.rfp_id))
    .orderBy(desc(document_imports.uploaded_at))
    .all();
  return imports.map((imp) => {
    const changes = db.select({ decision: document_import_changes.decision }).from(document_import_changes).where(eq(document_import_changes.document_import_id, imp.document_import_id)).all();
    return { ...imp, pending: changes.filter((c) => c.decision === "pending").length, accepted: changes.filter((c) => c.decision === "accepted").length };
  });
}
