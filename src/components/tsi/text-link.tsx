import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * A link inside running text or a row: link color, the shared focus ring. Standing alone it underlines on hover; `inline`, for a link inside a
 * sentence, keeps its underline at rest (design audit B10, axe link-in-text-block; DESIGN.md "Blue has one job").
 */
export function TextLink({ className, inline, ...props }: React.ComponentProps<typeof Link> & { inline?: boolean }) {
  return (
    <Link
      className={cn(inline ? "prose-link focus-visible:focus-ring" : "rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring", className)}
      {...props}
    />
  );
}
