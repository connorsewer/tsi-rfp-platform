import { insiderWords, trustDetail } from "@/lib/tsi/governance-map";

/**
 * A check's detail as an outside expert reads it on a review link. Internal codes
 * ("(D1 overlay, pending sign-off)", "(D3, Budish (Compliance))"), registry plumbing and the
 * superseded row are for the team, not for the expert; the finding itself stays word for word.
 */
export function expertDetail(detail: string): string {
  return insiderWords(trustDetail(detail))
    .replace(/\s*\((?:registry|[^()]*overlay[^()]*|D\d+(?:[^()]|\([^()]*\))*)\)/g, "")
    .replace(/\s*It supersedes the registry row, which says [^.]*\./g, "")
    .replace(/\bthe registry says\b/g, "TSI's records say")
    .replace(/\bregistry says\b/g, "TSI's records say")
    .replace(/ may not be asserted\b/g, " cannot go in an answer")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const ID = "[0-9a-f]{8}-[0-9a-f-]{27}";
/** The drafter's citation marker, `[<id>; <id>]` or the short `[S1]`, with the space before it. */
const CITE = new RegExp(`[ \\t]?\\[(?:${ID}(?:\\s*[;,]\\s*${ID})*|S\\d+(?:\\s*[;,]\\s*S\\d+)*)\\]`, "g");

/**
 * An expert question's subject or body as any person reads it. The drafter can echo the evidence
 * ids it was given in brackets; they mean nothing to a person, and an expert sees them on the
 * review link. Line breaks stay, so the question keeps its paragraphs.
 */
export function expertQuestionText(text: string): string {
  return text.replace(CITE, "").replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
}

/** D-336: past these, a question reads like a form from another department, and the easy reply is to attach a policy. */
export const EXPERT_QUESTION_MAX_WORDS = 80;
export const EXPERT_SUBJECT_MAX_WORDS = 10;
/** The team's own words for its machinery, which mean nothing to someone in operations or IT. */
const INSIDER = /\b(governed|evidence|snapshot|citations?|cited|drafter|library entr(?:y|ies)|SMEs?|subject[- ]matter experts?|requirement[ _]id)\b/gi;

/**
 * D-336. What makes an expert question hard for its reader: too long, a long subject, an id left
 * in, or the team's own words. Empty when the question reads plainly. Nothing is refused on it; the
 * eval holds the drafter to it.
 */
export function plainQuestionProblems(subject: string, body: string): string[] {
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const problems: string[] = [];
  if (words(body) > EXPERT_QUESTION_MAX_WORDS) problems.push(`the question is ${words(body)} words, over ${EXPERT_QUESTION_MAX_WORDS}`);
  if (words(subject) > EXPERT_SUBJECT_MAX_WORDS) problems.push(`the subject is ${words(subject)} words, over ${EXPERT_SUBJECT_MAX_WORDS}`);
  if (new RegExp(ID, "i").test(`${subject} ${body}`)) problems.push("it quotes a record id");
  const insider = [...new Set([...`${subject} ${body}`.matchAll(INSIDER)].map((m) => m[0].toLowerCase()))];
  if (insider.length) problems.push(`it says ${insider.map((w) => `"${w}"`).join(", ")}`);
  return problems;
}
