import Image from "next/image";
import { cn } from "@/lib/utils";

/** TSI's own symbol (the blue square-and-notch). Blue on both themes. */
export function TsiSymbol({ className }: { className?: string }) {
  return <Image src="/brand/tsi-symbol.png" alt="" width={682} height={851} className={cn("h-auto shrink-0", className)} />;
}

/** TSI's wordmark: black on light, white on dark. */
export function TsiWordmark({ className, label }: { className?: string; label?: string }) {
  return (
    <span className={cn("inline-flex shrink-0", className)} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <Image src="/brand/tsi-primary-black.png" alt="" width={1401} height={573} className="h-full w-auto dark:hidden" />
      <Image src="/brand/TSI_Primary_White.png" alt="" width={1401} height={573} className="hidden h-full w-auto dark:block" />
    </span>
  );
}
