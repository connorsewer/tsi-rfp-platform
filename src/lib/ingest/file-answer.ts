/**
 * Client-safe (no db). D-384: "What is this file?", the one question asked about a file when it is added (Add files) and
 * when it is corrected (the pencil on Files). Each answer stands for fields the app already has: whether the file is part of
 * the RFP or background (file-roles.ts), its type, and whether its requirements are listed. No new column, and Ask keeps
 * correcting a file with those same fields (package_file_correct).
 */
import { BACKGROUND_KINDS, KEEP_UNREAD, type BackgroundKind, isKind } from "./file-roles";

/** The four answers that are part of the RFP, then the background kinds, then keep without reading. */
export const RFP_ANSWERS = ["rfp", "addendum", "terms", "form"] as const;
export type RfpAnswer = (typeof RFP_ANSWERS)[number];
export type FileAnswer = RfpAnswer | BackgroundKind;

export const ANSWER_WORDS: Record<FileAnswer, string> = {
  rfp: "The RFP itself",
  addendum: "Addendum or answers to questions",
  terms: "Contract or terms to review",
  form: "Form, exhibit or price sheet",
  earlier_round: "Earlier round",
  buyer_report: "Buyer report",
  past_bid: "Past bid",
  contract: "Past contract",
  background: "Other background",
  keep_unread: "Keep without reading",
};

/** One line under an answer in the open list, where the name alone does not say what follows. */
export const ANSWER_HINTS: Partial<Record<FileAnswer, string>> = {
  rfp: "Its requirements are added to the list.",
  addendum: "Checked for changes. No requirements added.",
  terms: "Its requirements are added to the list, so experts can review them.",
  form: "Kept with the RFP. No requirements added.",
  keep_unread: "Never read, so Ask and drafting never see it.",
};

export const BACKGROUND_ANSWERS = BACKGROUND_KINDS.filter((k) => k !== KEEP_UNREAD);

export const isFileAnswer = (v: string): v is FileAnswer => (RFP_ANSWERS as readonly string[]).includes(v) || isKind(v);

/**
 * Item 4 S1: "Signet decides", the choice of no answer. The file keeps `requirements_source` null, the inventory reads its
 * content and types it, and `signetAnswer` gives its answer from that type. Nothing is stored for Signet's answer, so a later
 * inventory may always type the file again.
 */
export const SIGNET = "signet";
export type FileChoice = FileAnswer | typeof SIGNET;
export const isFileChoice = (v: string): v is FileChoice => v === SIGNET || isFileAnswer(v);
/** Its words in Add files, before the file is read, and in the pencil, after. */
export const SIGNET_WORDS = { adding: "Signet sets this after reading", set: "Let Signet decide" } as const;
/** The prefix on a guess from the file name in Add files: who is guessing. */
export const GUESS_PREFIX = "Signet's guess: ";

// The same test as extract/context.ts isSpreadsheet (this file is client-safe, so it cannot import that one).
const WORKBOOK = /\.xlsx?$/i;

/**
 * Signet's answer for a file nobody answered, from the type the inventory gave it after reading the content. One function,
 * used by sources.ts (what is read for requirements) and the Files pencil, so they always agree. Nothing may be missed, so a
 * file with no clear type is read as the RFP itself, and a workbook is read whatever it was typed (it is the questionnaire, or
 * a buyer's sheet whose cells take the answers). Only a price sheet or submission form that is not a workbook, and an
 * addendum, are not read for requirements; the addendum reads handle an addendum.
 */
export function signetAnswer(type: string, filename: string): RfpAnswer {
  if (type === "terms") return "terms";
  if (WORKBOOK.test(filename)) return "rfp";
  if (type === "addendum") return "addendum";
  if (type === "pricing_form" || type === "submission_form") return "form";
  // solicitation, questionnaire, attachment, unknown, and any free-text type the model gave.
  return "rfp";
}

/** Whether an answer lists the file's requirements. */
export const listsRequirements = (a: FileAnswer): boolean => a === "rfp" || a === "terms";

/**
 * The fields a choice sets. `kind` is the background kind ("" for a file that is part of the RFP), `type` the file type a
 * person sets (null leaves it to the inventory), and `requirements` whether its requirements are listed (null: Signet decides
 * from the type, `signetAnswer`).
 */
export function answerFields(a: FileChoice): { kind: BackgroundKind | ""; type: "addendum" | "terms" | null; requirements: boolean | null } {
  if (a === SIGNET) return { kind: "", type: null, requirements: null };
  if (isKind(a)) return { kind: a, type: null, requirements: false };
  return { kind: "", type: a === "addendum" || a === "terms" ? a : null, requirements: listsRequirements(a) };
}

// Clear cues in a file name. Terms come before forms: "Attachment B - Sample Agreement" is a contract to review.
const ADDENDUM = /addend|amend|(^|[^a-z])q\s*&\s*a([^a-z]|$)|q\s*and\s*a\b|questions?\s*(and|&)\s*answers?|clarification/i;
const TERMS = /agreement|contract|terms\s*(and|&)\s*conditions|(^|[^a-z])t\s*&\s*c([^a-z]|$)|(^|[^a-z])terms([^a-z]|$)/i;
// Only words that say "a form to fill in". Attachment, exhibit and appendix are left to the person: "RFP Attachment A - Scope of Work" holds requirements.
const FORM = /(^|[^a-z])forms?([^a-z]|$)|pricing|price|cost\s*sheet|worksheet/i;
const SHEET = /\.(xlsx?|csv)$/i;
const RFP = /(^|[^a-z])(rfp|rfq|rfi|ifb|itb|rfs)([^a-z]|$)|solicitation|request\s*for\s*(proposals?|quotes?|qualifications|information)|invitation\s*(to|for)\s*bid/i;
const REVISED = /revis|updated|reissu|(^|[^a-z])v\s*\d|version|corrected/i;

/**
 * Signet's guess from the file name alone (the file is not read yet when it is picked), or null when the name has no clear
 * cue: the person then chooses. A name that reads like the RFP is not guessed once requirements are listed, nor one that says
 * it is revised, because a wrong "Addendum" or "The RFP itself" there drops or doubles requirements without anyone seeing.
 */
export function guessAnswer(filename: string, hasRequirements: boolean): FileAnswer | null {
  const name = filename.replace(/[_.-]+/g, " ").replace(/ (pdf|docx?|xlsx?|txt|rtf|zip)$/i, "");
  if (REVISED.test(name) && RFP.test(name)) return null;
  if (ADDENDUM.test(name)) return "addendum";
  // "RFP for contract services" names the RFP and a contract at once: no clear cue, so the person chooses.
  if (TERMS.test(name)) return RFP.test(name) ? null : "terms";
  if (FORM.test(name) || SHEET.test(filename)) return "form";
  if (RFP.test(name)) return hasRequirements ? null : "rfp";
  return null;
}

/** The answer a stored file reads as today, for the pencil on Files. */
export function answerOf(f: { document_type: string; version_status: string; reads_requirements: boolean }): FileAnswer {
  if (f.version_status === "reference") {
    if (isKind(f.document_type)) return f.document_type;
    return f.document_type === "tsi_prior_response" ? "past_bid" : "background";
  }
  if (f.document_type === "terms") return f.reads_requirements ? "terms" : "form";
  if (f.reads_requirements) return "rfp";
  return f.document_type === "addendum" ? "addendum" : "form";
}

/** Add files: one choice per picked file, in the order the files are sent; `SIGNET` when the person did not press one. */
export const ANSWER_FIELD = "file_answer";
