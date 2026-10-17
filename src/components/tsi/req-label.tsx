import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * X-15: a requirement's label ("3.2.1", "Q14") is a locator, so it is always set in mono with
 * tabular figures, on the table, the Draft list, Today and the Library's used-in lists alike.
 */
export function ReqLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("font-mono tabular-nums", className)}>{children}</span>;
}
