import { PARAGRAPH_STYLES, type MarkedStyleId, type ParagraphStyle } from "@/lib/text/rich";

/**
 * D-653: how a marked answer style reads on screen (Writing, Answers and the editor's screen look),
 * in the app's own type. The "As in Word" paper draws them as the Style Template does (paper-look.ts).
 */
const LOOKS: Record<MarkedStyleId, string> = {
  lead: "font-sans text-title text-foreground",
  instruction: "text-muted-foreground",
  "eyebrow-blue": "font-sans text-meta font-semibold uppercase tracking-wide text-blue-text",
  "eyebrow-grey": "font-sans text-meta font-semibold tracking-wide text-muted-foreground",
  "debtnext-eyebrow-blue": "font-sans text-meta font-semibold tracking-wide text-blue-text [font-variant-caps:small-caps]",
  "debtnext-eyebrow-light-blue": "font-sans text-meta font-semibold uppercase tracking-wide text-blue-text",
  "kpi-number": "font-sans text-figure text-foreground",
  "kpi-label": "font-sans text-meta font-semibold text-foreground",
};

export const styledLook = (style: MarkedStyleId): string => LOOKS[style];

/** The offered styles stored with a "[[style:<id>]] " mark (lib/text/rich.ts). */
export const MARKED = PARAGRAPH_STYLES.filter((p) => p.mark.startsWith("[[")) as Array<ParagraphStyle & { id: MarkedStyleId }>;
export const markedId = (id: string | undefined): MarkedStyleId | null => MARKED.find((p) => p.id === id)?.id ?? null;
