"use client";

import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** DESIGN.md Shapes. Never disabled, so a press on an empty field puts the person in it. */
export function SendButton({ ready, running = false, lift = 0, inert, className }: { ready: boolean; running?: boolean; lift?: number; inert?: boolean; className?: string }) {
  return (
    <Button
      type="submit"
      size="icon"
      aria-label={running ? "Send next to Signet" : "Send to Signet"}
      inert={inert}
      className={cn("rounded-full after:absolute after:-inset-1 pointer-coarse:size-8 pointer-coarse:after:-inset-1.5", !ready && "bg-surface-hover text-tertiary hover:bg-surface-hover hover:text-muted-foreground", className)}
    >
      <ArrowUp key={lift} aria-hidden className={cn("size-4", lift > 0 && "motion-safe:animate-lift")} />
    </Button>
  );
}
