/**
 * D-552. What of a submitted proposal may reach a model. Connor's rule (Nov 4), "figures only": a
 * block that states what TSI charges, with a figure, never leaves the app; text about how TSI charges
 * with no figure is read. Then every amount of money left in what is sent becomes "[figure]".
 * Pure functions; the reader calls them before any model call.
 */

/** One unit of the file the model labels by id: a passage, or a sheet's name. */
export interface ProposalBlock {
  /** The block's place in the file, from 1. The model names blocks by it. */
  id: number;
  kind: "heading" | "sheet" | "paragraph" | "list_item" | "table_row";
  /** The file's words. Table cells are joined by " | ". */
  text: string;
  /** 1 to 6 for a heading or a sheet; 99 for every other block. */
  level: number;
  /** The table (or sheet) a row belongs to, from 1. */
  table?: number;
  /** Why the block is held back, when it is. A held block is never sent. */
  held?: HoldReason;
}

export type HoldReason = "price figure" | "blank price figure" | "figure in a price table" | "table with prices" | "figure under a price heading";

const BODY = 99;

/**
 * A charge word. "Rate" alone is not one: most rates in a proposal measure work ("Settlement Rate: 30%").
 * It counts when it names what is charged (a fee, hourly or flat rate, a rate of, our rates, a column
 * headed Rate), or when it sits beside an amount of money (see chargeFigure).
 */
const CHARGE_RATE = /\b(?:proposed|contingency|commission|fee|billing|hourly|daily|flat|service|placement|blended|pricing|discount|unit|per[- ]account)\s+rates?\b|\brates?\s+(?:of|card|sheet|schedule)\b|\b(?:our|tsi['’]?s|its|their)\s+rates?\b|(?:^|\|)\s*rates?\s*(?:\||$)/im;
const FEE_WORD = /\b(?:budgets?|fees?|bill(?:s|ed)?|commissions?|contingenc(?:y|ies)|costs?|charges?|charged|pric(?:e|es|ed|ing)|discounts?|compensation|billing|invoic(?:e|ed|ing)|surcharges?|markups?|frais|taux|co[uû]ts?|prix|tarifs?|honoraires)\b/i;
const MONEY = /(?:[$€£¥]|\b(?:USD|CAD|EUR|GBP|US\$|C\$)\s?)\s?\d|\d\s?(?:\$|€|£)(?!\w)|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|cents?|euros?)\b/i;
const NUMBER_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half|quarter|dozens?";
const MONEY_WORDS = new RegExp(String.raw`\b(?:${NUMBER_WORD})\b[\s-]*(?:\w+[\s-]+){0,2}(?:dollars?|cents?|percent|per cent|pour cent)\b`, "i");
const PERCENT = /\b\d{1,3}(?:[.,]\d+)?\s?%|\bpercent\b|\bper cent\b|\bpour cent\b/i;
const PER_UNIT = /\bper (?:account|month|letter|call|hour|file|transaction|record|claim|placement|statement|item|minute|unit|piece|page|agent|seat|FTE|year|annum)\b|\bpar (?:compte|mois|lettre|appel|heure|dossier)\b/i;
const BLANK_FIGURE = /\$\s?_{2,}|_{3,}\s?%/;
const PRICE_HEADING = /\bbudget\b|\bpric(?:e|es|ing)\b|\bcosts?\b|\bfees?\b|\bcompensation\b|\brate (?:card|sheet|schedule)\b|\bcommercial (?:proposal|terms|offer)\b|\btarifs?\b|\bprix\b|\bfrais\b|\bbilling rates?\b/i;

/** Rates and words that measure work or name something else, not what TSI charges. */
const NOT_A_CHARGE = /\b(?:liquidation|recovery|collection|complaint|retention|abandonment|contact|response|success|resolution|conversion|error|accuracy|attrition|turnover|close|closure|completion|participation|utilization|denial|approval|payment|cure|default|interest|growth|win|renewal|occupancy|answer|call|right[- ]party|penetration|delinquency)\s+rates?\b|\bworkers['’]?\s+compensation\b|\bcost[- ]effective\b|\bat no (?:additional )?cost\b/gi;

const feeWords = (text: string) => {
  const t = text.replace(NOT_A_CHARGE, " ");
  return FEE_WORD.test(t) || CHARGE_RATE.test(t);
};

/** How close (in characters) a figure must sit to a charge word to be a price. */
const NEAR = 60;
const FIGURES = [MONEY, MONEY_WORDS, PERCENT, PER_UNIT, BLANK_FIGURE].map((re) => new RegExp(re.source, "gi"));
const MONEY_FIGURES = [MONEY, MONEY_WORDS, BLANK_FIGURE].map((re) => new RegExp(re.source, "gi"));
const sentences = (text: string) => text.split(/(?<=[.!?;])\s+|\n|\s\|\s/);

/** A sentence that states a price: a figure beside a charge word, or an amount of money beside a rate. */
function chargeFigure(sentence: string): boolean {
  const s = sentence.replace(NOT_A_CHARGE, (m) => " ".repeat(m.length));
  const fees = [...s.matchAll(new RegExp(FEE_WORD.source, "gi")), ...s.matchAll(new RegExp(CHARGE_RATE.source, "gim"))].map((m) => m.index);
  const near = (at: number[], i: number) => at.some((j) => Math.abs(j - i) <= NEAR);
  for (const re of FIGURES) for (const m of s.matchAll(re)) if (near(fees, m.index)) return true;
  // "Training Rate: $42.80" is a charge; "Settlement Rate: 30%" is a measure.
  const rates = [...s.matchAll(/\brates?\b/gi)].map((m) => m.index);
  for (const re of MONEY_FIGURES) for (const m of s.matchAll(re)) if (near(rates, m.index)) return true;
  return false;
}

/** Why a block's own words hold it back, or null. */
export function heldByWords(text: string): HoldReason | null {
  if (BLANK_FIGURE.test(text) && feeWords(text)) return "blank price figure";
  // Each sentence or table cell with the one before it, so "Contingency fee | 25%" and a charge named in the sentence before its figure are seen together.
  const units = sentences(text);
  return units.some((u, i) => chargeFigure(u) || (i > 0 && chargeFigure(`${units[i - 1]} ${u}`))) ? "price figure" : null;
}

/** Any figure: an amount, a percent, a per-unit charge, a blank to fill, or a number after the row's own item number. */
export const hasFigure = (t: string): boolean =>
  MONEY.test(t) ||
  PERCENT.test(t) ||
  PER_UNIT.test(t) ||
  BLANK_FIGURE.test(t) ||
  MONEY_WORDS.test(t) ||
  /\b(?:hundred|thousand|million|billion)\b/i.test(t) ||
  // A number, after the row's own item number ("3.2 | …").
  /\b\d+(?:[.,]\d+)?\b/.test(t.replace(/^\s*\d+(?:\.\d+)*\s*\|?/, ""));

/** Marks the blocks that must never be sent. Changes `held` in place and returns the blocks. */
export function holdBack(blocks: ProposalBlock[]): ProposalBlock[] {
  for (const b of blocks) {
    const why = heldByWords(b.text);
    if (why) b.held = why;
  }
  const byTable = new Map<number, ProposalBlock[]>();
  for (const b of blocks) if (b.table) byTable.set(b.table, [...(byTable.get(b.table) ?? []), b]);
  for (const rows of byTable.values()) {
    const heldRows = rows.filter((r) => r.held).length;
    // A table whose first row names a charge holds every row with a figure. A table where many rows are prices is held whole.
    if (feeWords(rows[0].text)) for (const r of rows) if (r === rows[0] || hasFigure(r.text)) r.held ??= "figure in a price table";
    if (heldRows >= 0.3 * rows.length) for (const r of rows) r.held ??= "table with prices";
  }
  // Under a short heading about price, fees or cost, a block with a figure is held, until the next heading
  // of the same level or higher. Text under it with no figure (how TSI charges) is read.
  for (let i = 0; i < blocks.length; i++) {
    const h = blocks[i];
    if (h.level === BODY || h.text.split(/\s+/).length > 14 || !PRICE_HEADING.test(h.text.replace(NOT_A_CHARGE, " "))) continue;
    // A sheet named for prices covers all its rows; a heading, the next 25 blocks under it.
    for (let j = i + 1; j < blocks.length && (h.kind === "sheet" || j <= i + 25) && blocks[j].level > h.level; j++) if (hasFigure(blocks[j].text)) blocks[j].held ??= "figure under a price heading";
  }
  return blocks;
}

/** A number word, "points", or a money word on its own ("a dozen dollars"). */
const NUMBER_OR_POINTS = new RegExp(`\\b(?:${NUMBER_WORD}|points?|dollars?|cents?|euros?|pounds?)\\b`, "i");
const BARE_NUMBER_WORD = new RegExp(`\\b(?:${NUMBER_WORD})\\b`, "gi");
const WORDS_AMOUNT = new RegExp(`\\b(?:${NUMBER_WORD})\\b(?:[\\s-]+\\w+){0,5}?[\\s-]+(?:dollars?|cents?|percent|per cent|pour cent)\\b`, "gi");

/**
 * What the model sees of a block it may read: every number becomes "[figure]", with its % or currency,
 * and so does every number written in words. The model only says what each block is, which no figure
 * changes, so no figure of any kind leaves the app (Code review, Nov 18).
 */
export function masked(text: string): string {
  return text
    // An amount in words, from its first number word ("eighteen and a half per cent").
    .replace(WORDS_AMOUNT, "[figure]")
    .replace(/(?:[$€£¥]|\b(?:USD|CAD|EUR|GBP|US\$|C\$)\s?)?\s?\d+(?:[.,]\d+)*(?:\s?(?:%|percent\b|per cent\b|pour cent\b|[KMB]\b|thousand\b|million\b|billion\b|dollars?\b|cents?\b|euros?\b|\$|€|£))?/gi, (m) => (/^\s/.test(m) ? " [figure]" : "[figure]"))
    // Any other number in words ("twelve per loan").
    .replace(BARE_NUMBER_WORD, "[figure]");
}

/** An amount of money still in text that would be sent. The reader refuses to send a part where this finds one. */
export const MONEY_LEFT = MONEY;

/** The last guard on a block about to be sent, after masking: no digit in any script, no amount of money, and no figure beside a charge word. */
export const priceLeft = (maskedText: string): boolean => /\p{Nd}/u.test(maskedText) || MONEY_LEFT.test(maskedText) || heldByWords(maskedText) !== null;

/**
 * Text under a pricing question that may still be kept: no figure of any kind, no number in words or
 * in any script, no "points" or money word, and no sentence that states a charge. It leans to dropping
 * (Connor, Nov 18: "figures stay out").
 */
export function noPriceFigure(text: string): boolean {
  return !hasFigure(text) && !/\p{Nd}/u.test(text) && !NUMBER_OR_POINTS.test(text) && heldByWords(text) === null;
}
