/**
 * Parsing step 4 (design audit C1): how a scanned page's reading is told to a person. Three bands, with the
 * number after the words, never alone, and never "sure": the engine's number is a guess about itself.
 */

export type ScanBand = "clear" | "some_doubt" | "doubtful";

/** Under this, a word is highlighted as doubtful and a page as doubtful. */
export const DOUBTFUL_UNDER = 70;

export const bandOf = (conf: number): ScanBand => (conf >= 90 ? "clear" : conf >= DOUBTFUL_UNDER ? "some_doubt" : "doubtful");

const BAND_WORD: Record<ScanBand, string> = { clear: "read clearly", some_doubt: "some doubt", doubtful: "doubtful" };

/** "read clearly (94%)", "some doubt (78%)", "doubtful (61%)". */
export const bandLine = (conf: number): string => `${BAND_WORD[bandOf(conf)]} (${Math.round(conf)}%)`;

/** A word the engine was unsure of, as its tip reads: Read as "$10,000", doubtful (62%). */
export const doubtTip = (word: string, conf: number): string => `Read as “${word}”, ${bandLine(conf)}`;

/** A token holding a digit, $ or %: every one is highlighted on a scanned row, whatever the engine thought of it. */
export const isNumberToken = (token: string): boolean => /[\d$%]/.test(token);
