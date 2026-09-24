import { createCn } from "cn/config"

/**
 * Class merging that knows the design tokens in globals.css. Without this, a
 * size token like `text-table` reads as a text color and `cn("text-table",
 * "text-muted-foreground")` silently drops one of them (design audit DS-20).
 */
export const TEXT_SIZE_TOKENS = ["label-xs", "meta", "table", "body", "reading", "title-sm", "title", "figure", "figure-lg"] as const

export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [{ text: [...TEXT_SIZE_TOKENS] }],
      shadow: [{ shadow: ["raised", "overlay"] }],
    },
  },
})
