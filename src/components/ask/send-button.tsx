"use client";

import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Ask's Send (DESIGN.md Shapes): the one round button, inset in a pill or a rounded field so the curves
 * run together. Ink once there is something to send, a quiet grey circle until then; never disabled, so a
 * press on an empty field puts the person in it. The hit area reaches 40 px on a phone. `lift` replays the
 * arrow's hand-off each time it changes.
 */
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
