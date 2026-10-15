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
    .replace(/ may not be asserted\b/g, " can\u2019t go in an answer")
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
