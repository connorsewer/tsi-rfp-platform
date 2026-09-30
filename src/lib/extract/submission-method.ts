import { SUBMISSION_METHOD } from "@/lib/domain/enums";

export type SubmissionMethod = (typeof SUBMISSION_METHOD)[number];

/**
 * D-151. How the buyer wants the response, read from the words the package uses ("Submit through
 * Bonfire", "email one PDF to ...", "three hard copies in a sealed envelope"). Conservative: words
 * that could mean either (a bare "electronically", "submit online") map to nothing, and nothing
 * found is an empty list, never a guess.
 */
const WORDS: ReadonlyArray<[SubmissionMethod, RegExp]> = [
  ["portal", /\bportal\b|\bbonfire|\bariba\b|\bjaggaer\b|\bbidnet\b|\bmerx\b|\bsasktenders\b|\bopengov\b|\bbidsync\b|\bperiscope\b|\bbiddingo\b|\bsam\.gov\b|\be-?procurement\b|\be-?bidding\b|\bupload(?:ed)? (?:to|through|via|on|in)\b/i],
  ["email", /\be-?mail(?:ed)?\b/i],
  ["hard_copy", /\bhard[-_ ]?cop(?:y|ies)\b|\bpaper cop(?:y|ies)\b|\bprinted cop(?:y|ies)\b|\bsealed (?:envelope|package|box)\b|\bhand[- ]deliver|\bcourier\b|\boriginal and \w+ cop(?:y|ies)\b/i],
  ["usb", /\busb\b|\bflash drive\b|\bthumb drive\b/i],
];

export function submissionMethodsIn(text: string | null | undefined): SubmissionMethod[] {
  const t = (text ?? "").trim();
  if (!t) return [];
  // A value already in the enum's words ("portal", "hard_copy", ["email","portal"]).
  const exact = t
    .replace(/[[\]"]/g, "")
    .split(/[,;+]|\band\b/)
    .map((s) => s.trim().toLowerCase().replace(/[\s-]+/g, "_"))
    .filter(Boolean);
  if (exact.length > 0 && exact.every((s) => (SUBMISSION_METHOD as readonly string[]).includes(s))) return [...new Set(exact as SubmissionMethod[])];
  return WORDS.filter(([, re]) => re.test(t)).map(([m]) => m);
}

/** The first web address in the text, for the portal link the Triage checks start from. */
export function firstUrlIn(text: string | null | undefined): string | null {
  const m = /\bhttps?:\/\/[^\s)<>"']+/i.exec(text ?? "") ?? /\b(?:www\.)[^\s)<>"']+\.[a-z]{2,}[^\s)<>"']*/i.exec(text ?? "");
  if (!m) return null;
  const url = m[0].replace(/[.,;:]+$/, "");
  return /^https?:/i.test(url) ? url : `https://${url}`;
}
