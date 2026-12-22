import type { MarkedStyleId } from "@/lib/text/rich";

/**
 * D-653: how a marked answer style reads on screen (Writing, Answers and the editor's screen look),
 * in the app's own type. The "As in Word" paper draws them as the Style Template does (globals.css).
 */
const LOOKS: Record<MarkedStyleId, string> = {
  lead: "font-sans text-title text-foreground",
  instruction: "text-muted-foreground",
  "eyebrow-blue": "font-sans text-meta font-semibold uppercase tracking-wide text-link",
  "eyebrow-grey": "font-sans text-meta font-semibold tracking-wide text-muted-foreground",
  "debtnext-eyebrow-blue": "font-sans text-meta font-semibold tracking-wide text-link [font-variant-caps:small-caps]",
  "debtnext-eyebrow-light-blue": "font-sans text-meta font-semibold uppercase tracking-wide text-link",
  "kpi-number": "font-sans text-figure text-foreground",
  "kpi-label": "font-sans text-meta font-semibold text-foreground",
};

export const styledLook = (style: MarkedStyleId): string => LOOKS[style];
