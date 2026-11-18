import { asClause } from "./clause";
import { TEMPLATES, type TemplateId } from "./templates";

/**
 * D-414. The letter's body: everything between "Dear …" and the template's "The individual below is
 * authorized …", as one text with real paragraphs (a blank line between them). The address block,
 * Dear, the date and the signer stay their own fields; the authorized-representative sentence, the
 * contact block and the signature stay the template's own words.
 *
 * Every template's letter opens with the same two paragraphs (D-177). Until Signet or a person writes
 * the body, it is those two paragraphs as the file printed them before D-414: the template's words
 * with the clauses a person typed (`outcome`, `goal`), or their [brackets] when blank. So a letter on
 * live keeps its words, and "This response maps …" is ordinary text a person keeps or deletes.
 */

export const OUTCOME_BRACKET = "[state the core outcome the client is buying, in one plain sentence]";
export const GOAL_BRACKET = "[reference the client’s stated goal or pressure point]";
const TITLE_BRACKET = "[RFP / solicitation title]";
const CLIENT_BRACKET = "[Client name]";

/** The paragraph after the body, the template's own: the body ends where it starts. */
export const AFTER_BODY = /^The individual below is authorized\b/;

/** Words that already say what kind of document it is, so the type word is not added again. */
const NAMES_ITS_TYPE = /\b(request for|requests for|invitation (?:to|for)|solicitation|RFP|RFQ|RFI|RFX|ITB|IFB|ITN)\b/i;

/**
 * D-414, Nikki: "the Collection Services RFQ", with the article and the RFP's own type word, not the
 * bare title. A title that names its type ("Request for Proposals for …") only takes the article.
 */
export function letterTitle(title: string, word: string): string {
  const t = title.trim();
  if (!t) return TITLE_BRACKET;
  const bare = t.replace(/^the\s+/i, "");
  return NAMES_ITS_TYPE.test(bare) ? `the ${bare}` : `the ${bare} ${word}`;
}

/**
 * The company named in full once, with its short name after it: "Transworld Systems Inc. (TSI)". The
 * first mention only, and only when it does not already carry the short name.
 */
export function introduceCompany(text: string, template: TemplateId): string {
  const intro = TEMPLATES[template].introduces;
  if (!intro) return text;
  const name = intro.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const at = new RegExp(name).exec(text);
  if (!at) return text;
  const after = text.slice(at.index + at[0].length);
  if (after.startsWith(` (${intro.short})`)) return text;
  return `${text.slice(0, at.index + at[0].length)} (${intro.short})${after}`;
}

export interface StartLetter {
  template: TemplateId;
  /** The RFP title as the cover gives it. */
  title: string;
  /** The RFP's type word: RFP, RFQ, ITB (fill.ts `solicitationWord`). */
  word: string;
  client: string;
  /** The clauses a person typed before D-414; blank keeps the template's bracket. */
  outcome: string;
  goal: string;
}

/** The body before anyone writes one: the template's two paragraphs, as the file printed them. */
export function startLetter(s: StartLetter): string {
  const t = TEMPLATES[s.template];
  const outcome = s.outcome.trim() ? asClause(s.outcome) : OUTCOME_BRACKET;
  const goal = s.goal.trim() ? asClause(s.goal) : GOAL_BRACKET;
  const p1 = `On behalf of ${t.company}, thank you for the opportunity to respond to ${letterTitle(s.title, s.word)}. The pages that follow lay out how ${t.brand} will ${outcome}.`;
  const p2 = `${s.client.trim() || CLIENT_BRACKET} is working to ${goal}. This response maps each requirement to a specific capability, the team that owns it, and the result the client can expect. Where a number appears, it reflects ${t.brand} performance that the named contact below can verify.`;
  return introduceCompany(`${p1}\n\n${p2}`, s.template);
}

/** Whether a paragraph of the template is the first of the body it replaces. */
export const opensLetter = (words: string) => words.startsWith("On behalf of ");
/** Whether it is the second: the one that holds "[Client name] is working to". */
export const continuesLetter = (words: string) => words.includes(" is working to ");
