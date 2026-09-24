import Link from "next/link";
import { cn } from "@/lib/utils";

/** A link inside running text or a row: link color, underline on hover, the shared focus ring. */
export function TextLink({ className, ...props }: React.ComponentProps<typeof Link>) {
  return (
    <Link
      className={cn("rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring", className)}
      {...props}
    />
  );
}
