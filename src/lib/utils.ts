import { createCn } from "cn/config"

/**
 * Class merging that knows the design tokens in globals.css. Without this, a
 * size token like `text-table` reads as a text color and `cn("text-table",
 * "text-muted-foreground")` silently drops one of them.
 */
const TEXT_SIZE_TOKENS = ["label-xs", "meta", "control", "table", "body", "reading", "title-sm", "title", "rfp-title", "page-title", "figure-sm", "figure", "figure-lg", "lead-sm", "lead"] as const

/** Spacing and container tokens from `@theme`, so a caller's `h-8` or `max-w-full` replaces `h-row` or `max-w-pane`. */
const SPACING_TOKENS = ["row", "row-compact", "row-head", "control", "rail", "topbar", "measure", "sheet", "sheet-wide", "list", "shell-inset", "card-gap", "section-gap", "content-max", "side-column"] as const
const CONTAINER_TOKENS = ["pane", "split", "wide"] as const

export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [{ text: [...TEXT_SIZE_TOKENS] }],
      shadow: [{ shadow: ["raised", "overlay"] }],
      rounded: [{ rounded: ["bar"] }],
      h: [{ h: [...SPACING_TOKENS] }],
      w: [{ w: [...SPACING_TOKENS] }],
      "min-w": [{ "min-w": [...SPACING_TOKENS] }],
      "max-w": [{ "max-w": [...SPACING_TOKENS, ...CONTAINER_TOKENS] }],
    },
  },
})
