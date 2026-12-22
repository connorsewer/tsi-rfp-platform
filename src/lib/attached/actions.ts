import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { continueChain } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { content_items, domain_owners, package_items, people, rfp_opportunities } from "@/lib/domain/schema";
import { importEditedDocument, NO_MARKERS, readTaggedDocx } from "@/lib/export/upload";
import { excelCopyOutcome, libraryCopyOutcome, rfpCopyOutcome } from "@/lib/export/upload-lines";
import { importExcelCopy, readExcelCopy, TOO_DIFFERENT } from "@/lib/export/excel-back";
import { count } from "@/lib/format/count";
import { AddFilesError, addedLine, addFilesToRfp } from "@/lib/ingest/add-files";
import { ADD_FILES_NOTE_MAX, formatBytes, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import { addLibraryDocument, libraryFileProblem, sameFile, uploadFacts } from "@/lib/library/document-upload";
import { asSentCondition, sentLabel } from "@/lib/library/add-trust";
import { addProposalFile, bidLabel } from "@/lib/library/proposal-read-again";
import { addedFile, addSubmittedProposal, BUYER_MAX, foundLine, proposalFacts, proposalFileProblem, readsWithAi, readSubmittedProposal, savedOnOf } from "@/lib/library/proposal-upload";
import { DOC_TYPE_LABELS, DOC_TYPES } from "@/lib/retrieve/import/document-classify";
import { DOCUMENT_ORIGIN } from "@/lib/retrieve/import/documents";
import { classifyInBackground } from "@/lib/intake/auto-classify";
import { MAILBOX_CHANNEL_LABELS, MAILBOX_CHANNELS } from "@/lib/intake/mailbox/channels";
import { importEmails } from "@/lib/intake/mailbox/import";
import { importedIds, importLine, resultLines } from "@/lib/intake/mailbox/lines";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { whoLeft } from "@/lib/people/directory";
import { rfpShortName } from "@/lib/rfp/short-name";
import { fileKindProblem, refusalWords } from "@/lib/review/expert-files";
import { addWriterFile, canAddWriterFile } from "@/lib/review/writer-files";
import { ASK_FILE_LIMITS, fileBytes, ownFile, ownFiles, viewOf, type AskFileRow } from "./files";

/**
 * D-218. The acts that place a file the person attached in Ask: into the library, onto an RFP's
 * Files and checks, as an edited Word copy of the library or an RFP, into Intake as emails, or on a
 * person's page as their résumé or bio. Each runs the code the page's own upload runs, on the bytes Ask stored, and holds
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
  if (i.replaces && (!replaced || replaced.origin !== DOCUMENT_ORIGIN)) return nope("The document it replaces is not in the library any more.");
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

type ProposalInput = { file_id: string; buyer: string; sent_on?: string | null };

/** D-254: the proposal read as the Library's Add a submitted proposal reads it, before anything is kept. */
async function proposalPreview(db: Db, actor_id: string, i: ProposalInput): Promise<Preview> {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  const problem = proposalFileProblem(file.name, file.size_bytes);
  if (problem) return nope(problem);
  const bytes = fileBytes(file);
  if (!bytes) return refusal("ask_file_missing");
  const added = addedFile(db, createHash("sha256").update(bytes).digest("hex"));
  if (added) {
    return {
      says: `Read ${named(file)} again: it was added as the proposal to ${bidLabel(added)}. New and changed answers wait in From RFPs; earlier answers it no longer has leave From RFPs, and Undo puts them back`,
      shows: { file: viewOf(file), buyer: added.buyer, sent_on: added.sent_on, read_again: true },
      versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
      from: "ask_file",
    };
  }
  // D-552: the AI reader reads it in the background after the press, so the preview reads nothing and calls no model.
  if (readsWithAi(db, actor_id, file.name)) {
    const facts = proposalFacts(db, i, { saved_on: i.sent_on?.trim() ? null : savedOnOf(bytes, file.name) });
    if ("error" in facts) return nope(facts.error);
    return {
      says: `Add ${named(file)} as the proposal sent to ${quoted(facts.buyer)} on ${facts.sent_on}. Signet reads it with AI in the background and matches its answers against the library. Repeats count toward their entries; new and reworded answers wait in From RFPs for a person to decide`,
      shows: { file: viewOf(file), buyer: facts.buyer, sent_on: facts.sent_on, reader: "ai", rfp: facts.rfp },
      versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
      from: "ask_file",
    };
  }
  const read = await readSubmittedProposal(bytes, file.name);
  if ("error" in read) return nope(read.error);
  const facts = proposalFacts(db, i, read);
  if ("error" in facts) return nope(facts.error);
  return {
    says: `Add ${named(file)} as the proposal sent to ${quoted(facts.buyer)} on ${facts.sent_on}: ${count(read.pieces.length, "answer")} matched against the library. ${foundLine(read)} Repeats count toward their entries; new and reworded answers wait in From RFPs for a person to decide`,
    shows: { file: viewOf(file), buyer: facts.buyer, sent_on: facts.sent_on, answers: read.pieces.length, pricing_left_out: read.pricing, found: foundLine(read), rfp: facts.rfp },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
    // The file's name and its words came with the file.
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
  const held = db.select({ id: package_items.package_item_id }).from(package_items).where(onPackage(i.rfp_id)).all();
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

/** A list of quoted names: "a", "b" and "c". */
const listed = (files: readonly AskFileRow[]) => {
  const names = files.map((f) => quoted(f.name));
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
};

/** An edited Word copy, read as its page reads it before anything is stored: a .docx with the app's answer markers in it. */
async function copyRead(file: AskFileRow): Promise<{ items: number } | ActionRefusal> {
  if (file.ext !== ".docx") return nope("That file is not a Word document (.docx).");
  const bytes = fileBytes(file);
  if (!bytes) return refusal("ask_file_missing");
  try {
    const read = await readTaggedDocx(bytes);
    return read.items.length ? { items: read.items.length } : nope(NO_MARKERS);
  } catch (err) {
    return nope((err as Error).message);
  }
}

async function libraryCopyPreview(db: Db, actor_id: string, i: { file_id: string }): Promise<Preview> {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  const read = await copyRead(file);
  if ("ok" in read) return read;
  return {
    says: `Upload ${named(file)} as the library's edited copy: ${count(read.items, "entry", "entries")} from the app ${read.items === 1 ? "is" : "are"} in it, and each change waits for a person to accept it`,
    shows: { file: viewOf(file), boxes: read.items },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
    from: "ask_file",
  };
}

async function rfpCopyPreview(db: Db, actor_id: string, i: { rfp_id: string; file_id: string }): Promise<Preview> {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  const rfp = db.select({ rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return refusal("act_rfp_missing");
  if (file.ext === ".xlsx") return excelCopyPreview(db, file, i.rfp_id, rfpShortName(rfp));
  const read = await copyRead(file);
  if ("ok" in read) return read;
  return {
    says: `Upload ${named(file)} as the edited copy of ${rfpShortName(rfp)}: ${count(read.items, "answer")} from the app ${read.items === 1 ? "is" : "are"} in it, and each change waits for a person to accept it`,
    shows: { file: viewOf(file), boxes: read.items },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
    from: "ask_file",
  };
}

/** D-505: an Excel working copy, read and matched before anything is kept, as Send's Bring back from Excel reads it. */
async function excelCopyPreview(db: Db, file: AskFileRow, rfp_id: string, rfp: string): Promise<Preview> {
  const buffer = fileBytes(file);
  if (!buffer) return refusal("ask_file_missing");
  const r = await readExcelCopy(db, { rfp_id, file_name: file.name, buffer });
  if (!r.ok) return nope(r.message);
  const changed = r.read.proposals.length;
  // An edit an earlier bring-back already proposed is said, never folded into "unchanged".
  const before = r.read.excel.brought_before ?? 0;
  return {
    says: `Bring back ${named(file)} as the Excel working copy of ${rfp}: ${count(r.read.found, "answer")} found, ${changed} changed${before ? `, ${before} brought back before and waiting where they were first brought back` : ""}, and each change waits for a person to accept it${r.read.excel.too_different ? `. ${TOO_DIFFERENT.replace(/\.$/, "")}` : ""}`,
    shows: { file: viewOf(file), answers: r.read.found, changed },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
    from: "ask_file",
  };
}

/** Where an email came through, as a card's sentence says it. */
const THROUGH: Record<(typeof MAILBOX_CHANNELS)[number], string> = { shared_mailbox: "the shared RFP mailbox", aggregator_email: "a bid aggregator's email" };

type EmailsInput = { file_ids: string[]; source_channel: (typeof MAILBOX_CHANNELS)[number] };

function emailsPreview(db: Db, actor_id: string, i: EmailsInput): Preview {
  const files = ownFiles(db, actor_id, i.file_ids);
  if (!files?.length) return refusal("ask_file_missing");
  // Intake's Import emails takes .eml files only.
  const other = files.find((f) => f.ext !== ".eml");
  if (other) return nope(`${quoted(other.name)} is not an email file. Import emails takes .eml files.`);
  const total = files.reduce((n, f) => n + f.size_bytes, 0);
  if (total > UPLOAD_LIMIT_BYTES) return nope(`These files come to more than ${UPLOAD_LIMIT_MB} MB. Add them in smaller batches.`);
  return {
    says: `Import ${count(files.length, "email")} into Intake, as arriving through ${THROUGH[i.source_channel]}: ${listed(files)} (${formatBytes(total)})`,
    shows: { files: files.map(viewOf), source_channel: MAILBOX_CHANNEL_LABELS[i.source_channel] },
    versions: Object.fromEntries(files.map((f) => [`ask_files:${f.file_id}`, f.sha256.slice(0, 16)])),
    from: "ask_file",
  };
}

type PersonFileInput = { file_id: string; person_id: string; doc_type: "resume" | "bio"; title?: string | null };

function personFilePreview(db: Db, actor_id: string, i: PersonFileInput): Preview {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, i.person_id)).get();
  if (!person) return nope("That person is not on People.");
  // People's dialog offers a file only for someone current.
  if (whoLeft(db.select({ person_id: domain_owners.person_id, effective_to: domain_owners.effective_to }).from(domain_owners).where(eq(domain_owners.person_id, i.person_id)).all()).length)
    return nope(`${person.name} is marked as left, so no file is added for them.`);
  const problem = libraryFileProblem(file.name, file.size_bytes);
  if (problem) return nope(problem);
  const there = sameFile(db, file.sha256);
  if (there) return nope(`This file is already in the library as “${there.title}”.`);
  const facts = uploadFacts({ file_name: file.name, title: i.title, doc_type: i.doc_type, person: person.name }, new Date());
  return {
    says: `Add ${named(file)} to People as ${person.name}'s ${i.doc_type === "bio" ? "bio" : "résumé"}, ${quoted(facts.title)}, unreviewed`,
    shows: { file: viewOf(file), person: person.name, type: DOC_TYPE_LABELS[facts.doc_type], title: facts.title },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16), [`people:${i.person_id}`]: digest(person.name) },
    from: "ask_file",
  };
}

type ExpertFileInput = { rfp_id: string; sme_question_id: string; file_id: string };

/** D-337b2: the expert-question page's own checks on a file a writer adds, before the card is made and at the press. */
function expertFilePreview(db: Db, actor_id: string, i: ExpertFileInput): Preview {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  // The card reads the row: its type by name and its size. The press checks the bytes, as the page's upload does.
  const problem = fileKindProblem(file.name, file.size_bytes);
  if (problem) return nope(refusalWords(problem, "TSI").replace(", or write your reply", ", or paste what they said"));
  const scope = canAddWriterFile(db, i.rfp_id, i.sme_question_id);
  if ("ok" in scope) return nope(scope.message);
  const expert = db.select({ name: people.name }).from(people).where(eq(people.person_id, scope.person_id)).get()?.name ?? "the expert";
  return {
    says: scope.gate
      ? `Add ${named(file)} to ${expert}'s gate question ${quoted(scope.question.subject)} as a file they sent. Signet keeps it and does not read it, and it records nothing`
      : `Add ${named(file)} as a file ${expert} sent. Signet reads it to find answers to ${expert}'s open questions on this RFP, and it records nothing`,
    shows: { file: viewOf(file), expert, question: scope.question.subject, read: !scope.gate },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16), [`sme_questions:${scope.question.sme_question_id}`]: digest(scope.question.status) },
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

  /** D-254 through Ask: the Library's Add a submitted proposal, on a Word, Excel or PDF response the person attached (D-533). */
  library_add_proposal: defineAction({
    name: "library_add_proposal",
    title: "Add a submitted proposal",
    describe:
      "Matches a Word, Excel or PDF response TSI already sent, which the person attached, to the library, keeping answers with their questions.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      file_id,
      buyer: z.string().trim().min(1).max(BUYER_MAX).describe("The buyer the proposal went to, in the person's words."),
      sent_on: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullish()
        .describe("The day it was sent, as YYYY-MM-DD, or null to use the day the file was last saved."),
    }),
    preview: (i, { db, principal }) => proposalPreview(db, principal.actor_id, i),
    lasting: "The proposal's answers stay with its bid, and each new or reworded one waits in From RFPs until a person adds it or dismisses it.",
    refresh: () => ["/content", "/content/inbox"],
    run: async (i, { db, principal }) => {
      const p = await proposalPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      const r = await addProposalFile(db, { file_name: file.name, buffer, buyer: i.buyer, sent_on: i.sent_on, actor_id: principal.actor_id, via: "ask" });
      return r.ok ? { ok: true as const, message: r.message, ...("read_again" in r && r.batch_id ? { id: r.batch_id } : {}) } : nope(r.message);
    },
  }),

  /**
   * D-380 through Ask (S2-147): the same Add a submitted proposal with "TSI approved this proposal before it was sent".
   * An always-human card: the person selects the box and presses; Ask never selects it. The press records the
   * approval under the person, with the condition "Approved as sent to <buyer>, <date>"; the checks still hold what they flag.
   */
  library_add_approved_proposal: defineAction({
    name: "library_add_approved_proposal",
    title: "Add a submitted proposal TSI approved before it was sent",
    describe:
      "Adds a Word, Excel or PDF response TSI approved before it was sent and approves its answers under the person's name, leaving flagged entries for their own page.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    input: z.object({
      file_id,
      buyer: z.string().trim().min(1).max(BUYER_MAX).describe("The buyer the proposal went to, in the person's words."),
      sent_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("The day it was sent, as YYYY-MM-DD. The approval names it, so it is needed."),
      approved_before_sent: z.boolean().nullish().describe("Only the person sets this, on the card."),
    }),
    person: [{ name: "approved_before_sent", label: "TSI approved this proposal before it was sent", kind: "check", required: true }],
    preview: async (i, { db, principal }) => {
      const p = await proposalPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      return {
        ...p,
        says: `Add ${p.shows && typeof p.shows === "object" && "answers" in p.shows ? count(Number(p.shows.answers), "answer") : "the answers"} from the proposal sent to ${quoted(i.buyer)} on ${i.sent_on} and approve them under your name, with the condition "${asSentCondition(i.buyer.trim(), sentLabel(i.sent_on))}". Entries the checks flag are left for their own page. This card has no Undo: each approval can be taken back on the entry's page`,
      };
    },
    lasting: "Each approval stays on the entry's record under the person's name, with the condition naming the buyer and the date.",
    refresh: () => ["/content", "/content/inbox", "/content/review"],
    run: async (i, { db, principal }) => {
      if (i.approved_before_sent !== true) return nope("Select TSI approved this proposal before it was sent, or add it without approving.");
      const p = await proposalPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      const r = await addSubmittedProposal(db, { file_name: file.name, buffer, buyer: i.buyer, sent_on: i.sent_on, actor_id: principal.actor_id, via: "ask", approved_before_sent: true });
      if (!r.ok) return nope(r.message);
      const batches = r.approved?.batch_ids ?? [];
      // As library_bulk_decide_trust: one batch is one Undo where the app offers it.
      return { ok: true as const, message: [r.message, ...(r.lines ?? []).map((l) => `${l}.`)].join(" "), held: r.approved?.held ?? [], ...(batches.length === 1 ? { batch_id: batches[0], undoable: true } : {}) };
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

  /** The Library's Upload edited copy, on a .docx the person attached: each change it proposes waits for a person. */
  library_upload_copy: defineAction({
    name: "library_upload_copy",
    title: "Upload the library's edited copy",
    describe: "Reads an edited Word copy of library entries the person attached, as the Library's Upload edited copy does; each change waits for a person.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ file_id }),
    preview: (i, { db, principal }) => libraryCopyPreview(db, principal.actor_id, i),
    lasting: "The copy is kept, and each change it proposes waits on the library's changes for a person to accept or dismiss it.",
    refresh: () => ["/content"],
    run: async (i, { db, principal }) => {
      const p = await libraryCopyPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      const r = await importEditedDocument(db, { rfp_id: null, file_name: file.name, buffer, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, ...libraryCopyOutcome(r), document_import_id: r.document_import_id } : nope(r.message);
    },
  }),

  /** An RFP's Upload edited copy, on a .docx the person attached: answers' changes wait for a person, comments come back to their threads (D-204). D-505: on an .xlsx, Send's Bring back from Excel. */
  rfp_upload_edited_copy: defineAction({
    name: "rfp_upload_edited_copy",
    title: "Upload the edited copy",
    describe: "Reads an RFP's edited Word copy or Excel working copy the person attached, as Send does; each change waits for a person.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1).describe("The RFP's id."), file_id }),
    preview: (i, { db, principal }) => rfpCopyPreview(db, principal.actor_id, i),
    lasting: "The copy is kept, each answer's change waits on the RFP's changes for a person to accept or dismiss it, and its comments stay on their threads.",
    refresh: (i) => [`/rfps/${i.rfp_id}/export`, `/rfps/${i.rfp_id}/drafting/document`],
    run: async (i, { db, principal }) => {
      const p = await rfpCopyPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      if (file.ext === ".xlsx") {
        const x = await importExcelCopy(db, { rfp_id: i.rfp_id, file_name: file.name, buffer, actor_id: principal.actor_id });
        return x.ok ? { ok: true as const, ...excelCopyOutcome(i.rfp_id, x), document_import_id: x.document_import_id } : nope(x.message);
      }
      const r = await importEditedDocument(db, { rfp_id: i.rfp_id, file_name: file.name, buffer, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, ...(await rfpCopyOutcome(db, i.rfp_id, buffer, r)), document_import_id: r.document_import_id } : nope(r.message);
    },
  }),

  /** Intake's Import emails, on .eml files the person attached: each becomes an intake item, read on arrival as the page reads it. */
  intake_import_emails: defineAction({
    name: "intake_import_emails",
    title: "Import emails",
    describe: "Imports .eml files the person attached into Intake, as Intake's own Import emails does: each email becomes an intake item, read as it arrives.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      file_ids: z.array(file_id).min(1).max(ASK_FILE_LIMITS.message).describe("The .eml files to import, by their file_ids from the person's message."),
      source_channel: z.enum(MAILBOX_CHANNELS).describe(`Where the emails came from: ${MAILBOX_CHANNELS.join(" or ")}.`),
    }),
    preview: (i, { db, principal }) => emailsPreview(db, principal.actor_id, i),
    lasting: "Each email becomes an intake item for a person to decide, read on arrival and charged to whoever presses.",
    refresh: () => ["/"],
    run: async (i, { db, principal, gateway }) => {
      const p = emailsPreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      const emails: Array<{ name: string; bytes: Buffer }> = [];
      for (const row of ownFiles(db, principal.actor_id, i.file_ids)!) {
        const bytes = fileBytes(row);
        if (!bytes) return refusal("ask_file_missing");
        emails.push({ name: row.name, bytes });
      }
      const summary = await importEmails(db, emails, { source_channel: i.source_channel, actor_id: principal.actor_id, actor_type: "user" });
      const ids = importedIds(summary);
      if (ids.length) classifyInBackground(db, await gatewayOf(gateway), ids);
      return { ok: true as const, message: importLine(summary), imported: summary.imported, duplicates: summary.duplicates, failed: summary.failed, lines: resultLines(summary) };
    },
  }),

  /** People's Add a file for a person, on a file the person attached: their résumé or bio, in the library, unreviewed. */
  person_add_file: defineAction({
    name: "person_add_file",
    title: "Add a person's file",
    describe: "Adds a file the person attached to someone on People as their résumé or bio, unreviewed, as People's own Add a file does.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({
      file_id,
      person_id: z.string().min(1).describe("The person on People the file is about, by their id."),
      doc_type: z.enum(["resume", "bio"]).describe("resume or bio."),
      title: z.string().trim().min(1).max(300).nullish().describe("The document's title, or null to read it from the file's name."),
    }),
    preview: (i, { db, principal }) => personFilePreview(db, principal.actor_id, i),
    lasting: "The file stays on the person's page and in the library, unreviewed, until a person retires it.",
    refresh: () => ["/people", "/content", "/settings/people"],
    run: async (i, { db, principal }) => {
      const p = personFilePreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, i.person_id)).get()!;
      const r = await addLibraryDocument(db, { file_name: file.name, buffer, actor_id: principal.actor_id, title: i.title, doc_type: i.doc_type, person: person.name });
      return r.ok ? { ok: true as const, message: r.message, content_item_id: r.id } : nope(r.message);
    },
  }),

  /**
   * D-337b2 through Ask: Expert questions' Add a file the expert sent, on a file the person attached.
   * It places the file and starts Signet's reading, charged to the person; it never records an answer.
   * The person records with sme_answer_record, on its own card. On a gate question the file is kept, never read.
   */
  sme_file_add: defineAction({
    name: "sme_file_add",
    title: "Add a file the expert sent",
    describe: "Adds a file the person attached as one an expert emailed, on their open question; it records no answer.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id."),
      sme_question_id: z.string().min(1).describe("The expert question's id, from the RFP's Expert questions page (questions[].id)."),
      file_id,
    }),
    preview: (i, { db, principal }) => expertFilePreview(db, principal.actor_id, i),
    lasting: "The file stays with the expert's open questions until a writer removes it on Expert questions.",
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: async (i, { db, principal, gateway }) => {
      const p = expertFilePreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const buffer = fileBytes(file);
      if (!buffer) return refusal("ask_file_missing");
      const r = addWriterFile(db, await gatewayOf(gateway), { rfp_id: i.rfp_id, sme_question_id: i.sme_question_id, file_name: file.name, buffer, actor_id: principal.actor_id, via: "ask" });
      if (!r.ok) return nope(r.message);
      return {
        ok: true as const,
        message: r.gate ? `Added ${file.name}. Signet keeps it and does not read it.` : `Added ${file.name}. Signet is reading it. Its lines are Signet's reading, not the expert's words, and nothing is recorded until a person records an answer.`,
        expert_file_read_id: r.row.expert_file_read_id,
      };
    },
  }),
};
