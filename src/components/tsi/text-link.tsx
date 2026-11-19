import Link from "@/components/ui/link";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";

/**
 * The two link looks (DESIGN.md "Blue has one job"). Standing alone (a row, a cell, a list of files, a line that is only the link), a link
 * underlines on hover; inside a sentence it keeps a soft underline at rest, because against secondary text the hue alone is under 1.5:1
 * (axe link-in-text-block). Standing alone, a link answers a 44 px tall press on a touch screen. Every link takes one of these; links.test.ts fails on a hand-written `text-link` anywhere else.
 * The strings are for an element that can't be a TextLink: a <summary>, a button that reads as a link, an <a download>.
 */
export const LINK_ALONE = `${HIT_Y} rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring`;
export const LINK_INLINE = "prose-link focus-visible:focus-ring";
/**
 * A link repeated down a page or kept quiet beside the page's acts (each empty answer's "Start this answer", "Next question with
 * no draft"): ink with an underline at rest, so it still reads as a link, and blue on hover and focus. 44 px tall to a touch.
 */
export const LINK_QUIET = `${HIT_Y} rounded-xs text-foreground underline decoration-border-strong underline-offset-2 outline-none hover:text-link hover:decoration-current focus-visible:text-link focus-visible:focus-ring`;

/** A link, standing alone by default; `inline` for one inside a sentence. */
export function TextLink({ className, inline, ...props }: React.ComponentProps<typeof Link> & { inline?: boolean }) {
  return <Link className={cn(inline ? LINK_INLINE : LINK_ALONE, className)} {...props} />;
}
