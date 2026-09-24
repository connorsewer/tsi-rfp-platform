"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

const noop = () => () => {};
const isApple = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Audit T-12. The keys as this computer names them: TSI runs Windows, so ⌘ reads Ctrl there.
 * The server renders the Mac glyphs; the browser swaps them on first paint.
 */
export function useModKeys(): boolean {
  return useSyncExternalStore(noop, isApple, () => true);
}

export function forPlatform(keys: string, apple: boolean): string {
  if (apple) return keys;
  return keys.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘/g, "Ctrl+").replace(/⇧/g, "Shift+").replace(/⌥/g, "Alt+").replace(/\+↵/g, "+Enter");
}

/**
 * A shortcut hint on a button or in a footer. Pass the keys as a Mac user reads them ("⌘↵", "J").
 * Hidden below tablet width and on touch screens, where there is usually no keyboard (audit 2 SH-28).
 * Screen readers skip it, so a button's name is its words alone (audit IX-12); pass `spoken` where
 * the keys are the point, as in the shortcuts list or a key legend.
 */
export function KbdHint({ children, className, onDark, spoken }: { children: React.ReactNode; className?: string; onDark?: boolean; spoken?: boolean }) {
  const apple = useModKeys();
  return (
    <kbd
      aria-hidden={spoken ? undefined : true}
      className={cn(
        "kbd max-md:hidden pointer-coarse:hidden",
        onDark && "border-[color-mix(in_oklch,currentColor_35%,transparent)] bg-transparent text-inherit opacity-80",
        className,
      )}
    >
      {typeof children === "string" ? forPlatform(children, apple) : children}
    </kbd>
  );
}
