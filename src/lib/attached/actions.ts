import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { continueChain } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { content_items, package_items, rfp_opportunities } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { AddFilesError, addedLine, addFilesToRfp } from "@/lib/ingest/add-files";
import { ADD_FILES_NOTE_MAX, formatBytes, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import { addLibraryDocument, libraryFileProblem, sameFile, uploadFacts } from "@/lib/library/document-upload";
import { DOC_TYPE_LABELS, DOC_TYPES } from "@/lib/retrieve/import/document-classify";
import { DOCUMENT_ORIGIN } from "@/lib/retrieve/import/documents";
import { rfpShortName } from "@/lib/rfp/short-name";
import { ASK_FILE_LIMITS, fileBytes, ownFile, ownFiles, viewOf, type AskFileRow } from "./files";

/**
 * D-218. The acts that place a file the person attached in Ask: into the library, or onto an RFP's
 * Files and checks. Each runs the code the page's own upload runs, on the bytes Ask stored, and holds
 * the file to that page's limits before its card is made and again at the press, so a file Ask took
 * never lands through a looser check. Each goes on a card a person presses (do, no reverse): Ask
 * never places a file itself. A file that isn't the person's own reads as missing, in the preview and
 * the run alike. No page button takes a staged file, so these are Ask's alone (`ASK_ONLY_PAGES`).
 */
type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);
const file_id = z.string().min(1).max(100).describe("A file the person attached, by its file_id from their message.");

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a run starts. */
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

/** A file's name and size as a card says them. */
const named = (f: AskFileRow) => `${quoted(f.name)} (${formatBytes(f.size_bytes)})`;

type LibraryInput = { file_id: string; title?: string | null; doc_type?: (typeof DOC_TYPES)[number] | null; entity?: "TSI" | "TSI Canada" | null; valid_through?: string | null; replaces?: string | null };

function libraryPreview(db: Db, actor_id: string, i: LibraryInput): Preview {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  const problem = libraryFileProblem(file.name, file.size_bytes);
  if (problem) return nope(problem);
  // The library takes the same bytes once (`addLibraryDocument`), so a card that would add nothing isn't made.
  const there = sameFile(db, file.sha256);
  if (there) return nope(`This file is already in the library as “${there.title}”.`);
  const replaced = i.replaces
    ? db.select({ id: content_items.content_item_id, title: content_items.title, origin: content_items.origin, version: content_items.version }).from(content_items).where(eq(content_items.content_item_id, i.replaces)).get()
    : undefined;
  if (i.replaces && (!replaced || replaced.origin !== DOCUMENT_ORIGIN)) return nope("The document it replaces isn't in the library any more.");
  const facts = uploadFacts({ file_name: file.name, title: i.title, doc_type: i.doc_type, entity: i.entity, valid_through: i.valid_through }, new Date());
  const where = facts.shelf === "people" ? "People" : "the library";
  return {
    says: `Add ${named(file)} to ${where} as ${quoted(facts.title)} (${DOC_TYPE_LABELS[facts.doc_type]}), unreviewed${replaced ? `, replacing ${quoted(replaced.title)}` : ""}`,
    shows: { file: viewOf(file), title: facts.title, type: DOC_TYPE_LABELS[facts.doc_type], on: where, entity: facts.entity, valid_through: facts.valid_through, replaces: replaced ? { id: replaced.id, title: replaced.title } : null },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16), ...(replaced ? { [`content_items:${replaced.id}`]: replaced.version } : {}) },
    // The file's name, and a title read from it, came with the file.
    from: "ask_file",
  };
}

type PackageInput = { rfp_id: string; file_ids: string[]; note?: string | null };

function packagePreview(db: Db, actor_id: string, i: PackageInput): Preview {
  const files = ownFiles(db, actor_id, i.file_ids);
  if (!files?.length) return refusal("ask_file_missing");
  const total = files.reduce((n, f) => n + f.size_bytes, 0);
  // Files and checks' own limit on one batch (`addFilesToRfp`).
  if (total > UPLOAD_LIMIT_BYTES) return nope(`These files come to more than ${UPLOAD_LIMIT_MB} MB. Add them in smaller batches.`);
  const rfp = db.select({ rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return refusal("act_rfp_missing");
  const held = db.select({ id: package_items.package_item_id }).from(package_items).where(eq(package_items.rfp_id, i.rfp_id)).all();
  const note = i.note?.trim();
  const names = files.map((f) => quoted(f.name));
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return {
    says: `Add ${count(files.length, "file")} to Files and checks for ${rfpShortName(rfp)}: ${list} (${formatBytes(total)})${note ? `, noted ${quoted(note)}` : ""}`,
    shows: { files: files.map(viewOf), note: note || null },
    versions: { ...Object.fromEntries(files.map((f) => [`ask_files:${f.file_id}`, f.sha256.slice(0, 16)])), [`package_items:${i.rfp_id}`]: digest(held.map((h) => h.id).sort()) },
    from: "ask_file",
  };
}

export const ASK_FILE_ACTIONS = {
  /** D-097 through Ask: the Library's Add a document, on a file the person attached. */
  library_add_document: defineAction({
    name: "library_add_document",
    title: "Add a document",
    describe: "Adds a file the person attached to the library as an unreviewed document, as the Library's own Add a document does.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      file_id,
      title: z.string().trim().min(1).max(300).nullish().describe("The document's title in the library, or null to read it from the file's name."),
      doc_type: z.enum(DOC_TYPES).nullish().describe("What the document is, or null to read it from the file's name."),
      entity: z.enum(["TSI", "TSI Canada"]).nullish().describe("The company it is for, or null to read it from the file's name."),
      valid_through: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullish()
        .describe("The last day a certificate or policy is valid, as YYYY-MM-DD, or null when it has none."),
      replaces: z.string().min(1).max(100).nullish().describe("The library document this is a newer copy of, by its id from the library, or null when it replaces none."),
    }),
    preview: (i, { db, principal }) => libraryPreview(db, principal.actor_id, i),
    lasting: "The document stays in the library, unreviewed, until a person retires it.",
    refresh: (i) => ["/content", "/people", ...(i.replaces ? [`/content/${i.replaces}`] : [])],
    run: async (i, { db, principal }) => {
      const p = libraryPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      const r = await addLibraryDocument(db, { file_name: file.name, buffer, actor_id: principal.actor_id, title: i.title, doc_type: i.doc_type, entity: i.entity, valid_through: i.valid_through, replaces: i.replaces });
      return r.ok ? { ok: true as const, message: r.message, content_item_id: r.id } : nope(r.message);
    },
  }),

  /** Files and checks' Add files, on files the person attached: stored, read locally, and the inventory starts again as the page starts it. */
  package_add_files: defineAction({
    name: "package_add_files",
    title: "Add files",
    describe: "Adds files the person attached to an RFP's Files and checks, as its own Add files does, and starts the inventory again to type them.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id."),
      file_ids: z.array(file_id).min(1).max(ASK_FILE_LIMITS.message).describe("The files to add, by their file_ids from the person's message."),
      note: z.string().trim().max(ADD_FILES_NOTE_MAX).nullish().describe('Why these arrived, in the person\'s words ("Addendum 2"), kept with each file, or null for no note.'),
    }),
    preview: (i, { db, principal }) => packagePreview(db, principal.actor_id, i),
    lasting: "The files stay on the RFP's Files and checks, and a file named like one already there replaces it as the newer copy.",
    rfp: (i) => i.rfp_id,
    run: async (i, { db, principal, gateway }) => {
      const p = packagePreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const files: Array<{ original_filename: string; buffer: Buffer }> = [];
      for (const row of ownFiles(db, principal.actor_id, i.file_ids)!) {
        const buffer = fileBytes(row);
        if (!buffer) return refusal("ask_file_missing");
        files.push({ original_filename: row.name, buffer });
      }
      try {
        const result = await addFilesToRfp(db, i.rfp_id, { files, note: i.note ?? "", added_by: principal.actor_id });
        const typing = continueChain(db, await gatewayOf(gateway), i.rfp_id, "files_added");
        return { ok: true as const, message: addedLine(result.added, !!typing), package_item_ids: result.added.map((a) => a.package_item_id) };
      } catch (err) {
        if (err instanceof AddFilesError) return nope(err.message);
        throw err;
      }
    },
  }),
};
