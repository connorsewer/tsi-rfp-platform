/**
 * D-653. The paragraph styles writers pick in the editor's Style menu, from the TSI Style Template.
 * TSI uses the one template for every bid, DebtNext included, so every bid offers every style here.
 * Lists, tables, questions and the spacing variants are not here: Signet sets them at export.
 *
 * `id` is stored in answers (`[[style:<id>]]`, lib/text/rich.ts) and is permanent: ids are added,
 * never renamed or removed. A style that is no longer offered moves to RETIRED_STYLE_IDS and reads
 * as Body text. Headings keep their "#" marks (D-276) and Body text has none.
 */

import { STYLE_CATALOG } from "./catalog.generated";

export const STYLE_GROUPS = ["Text", "Headings", "Labels and figures"] as const;
export type StyleGroup = (typeof STYLE_GROUPS)[number];
/** The Style menu's last group: the word styles, set on selected words. */
export const WORD_STYLE_GROUP = "Selected words";

export const OFFERED_STYLES = [
  { id: "body", label: "Body text", group: "Text", word: "TSIBodyText", key: 0 },
  { id: "lead", label: "Lead", group: "Text", word: "TSILead", key: 4 },
  { id: "instruction", label: "Instruction", group: "Text", word: "TSIInstruction" },
  { id: "h1", label: "Heading 1", group: "Headings", word: "TSIHeading1", key: 1 },
  { id: "h2", label: "Heading 2", group: "Headings", word: "TSIHeading2", key: 2 },
  { id: "h3", label: "Heading 3", group: "Headings", word: "TSIHeading3", key: 3 },
  { id: "eyebrow-blue", label: "Eyebrow blue", group: "Labels and figures", word: "TSIEyebrowBlue" },
  { id: "eyebrow-grey", label: "Eyebrow grey", group: "Labels and figures", word: "TSIEyebrowGrey" },
  { id: "debtnext-eyebrow-blue", label: "DebtNext eyebrow blue", group: "Labels and figures", word: "DebtNextEyebrowBlue" },
  { id: "debtnext-eyebrow-light-blue", label: "DebtNext eyebrow light blue", group: "Labels and figures", word: "DebtNextEyebrowLightBlue" },
  { id: "kpi-number", label: "KPI number", group: "Labels and figures", word: "TSIKPINumber" },
  { id: "kpi-label", label: "KPI label", group: "Labels and figures", word: "TSIKPILabel" },
] as const satisfies ReadonlyArray<{ id: string; label: string; group: StyleGroup; word: string; key?: number }>;

export type OfferedStyle = (typeof OFFERED_STYLES)[number];
export type OfferedStyleId = OfferedStyle["id"];

/**
 * D-653: the word (character) styles writers set on selected words, stored as
 * `[[run:<id>]]Words[[/run]]` (lib/text/rich.ts). Their ids are permanent in the same way; a
 * retired one moves to RETIRED_STYLE_IDS and its words read with no colour.
 */
export const CHARACTER_STYLES = [
  { id: "dark-blue", label: "Dark blue", word: "TSICharacterStyleDarkBlue" },
  { id: "light-blue", label: "Light blue", word: "TSICharacterStyleLightBlue" },
] as const satisfies ReadonlyArray<{ id: string; label: string; word: string }>;

export type CharacterStyle = (typeof CHARACTER_STYLES)[number];
export type CharacterStyleId = CharacterStyle["id"];
export const characterStyle = (id: string): CharacterStyle | undefined => CHARACTER_STYLES.find((s) => s.id === id);

/** Ids once offered and now read as Body text, so a stored answer never shows its mark. */
export const RETIRED_STYLE_IDS: readonly string[] = [];

/** The Word name of an offered style, as the Style Template names it. */
export function wordName(style: { word: string }): string {
  return STYLE_CATALOG.find((s) => s.id === style.word)?.name ?? style.word;
}

export const offeredStyle = (id: string): OfferedStyle | undefined => OFFERED_STYLES.find((s) => s.id === id);
