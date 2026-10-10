import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * The two link looks (DESIGN.md "Blue has one job"). Standing alone (a row, a cell, a list of files, a line that is only the link), a link
 * underlines on hover; inside a sentence it keeps a soft underline at rest, because against secondary text the hue alone is under 1.5:1
 * (design audit B10, axe link-in-text-block). Every link takes one of these; links.test.ts fails on a hand-written `text-link` anywhere else.
 * The strings are for an element that can't be a TextLink: a <summary>, a button that reads as a link, an <a download>.
 */
export const LINK_ALONE = "rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring";
export const LINK_INLINE = "prose-link focus-visible:focus-ring";

/** A link, standing alone by default; `inline` for one inside a sentence. */
export function TextLink({ className, inline, ...props }: React.ComponentProps<typeof Link> & { inline?: boolean }) {
  return <Link className={cn(inline ? LINK_INLINE : LINK_ALONE, className)} {...props} />;
}
