import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The one progress spinner (audit DS-11). Decorative: the button or line beside it says what is
 * happening. It takes the size of the icon slot it sits in; reduced motion stops it (globals.css).
 * The job tray's (`tray`) also holds still while Ask's working line sweeps: one pulse per screen.
 */
export function Spinner({ className, tray }: { className?: string; tray?: boolean }) {
  return <LoaderCircle aria-hidden data-slot="spinner" data-tray={tray || undefined} className={cn("animate-[tsi-spin_900ms_linear_infinite]", className)} />;
}
