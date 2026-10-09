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

/** Keys inside a sentence or a tooltip ("Press ⌘K on any page"), named as this computer names them. */
export function usePlatformKeys(): (text: string) => string {
  const apple = useModKeys();
  return (text) => forPlatform(text, apple);
}

/** Text that names keys, as plain text: the server renders the Mac glyphs, Windows reads Ctrl. */
export function PlatformKeys({ children }: { children: string }) {
  return <>{usePlatformKeys()(children)}</>;
}

/**
 * A shortcut hint on a button or in a footer, hidden from screen readers so it stays out of the
 * button's name (audit IX-12); pass `announce` where the keys are the content, as in the shortcuts list. Pass the keys as a Mac user reads them ("⌘↵", "J").
 * Hidden below tablet width and on touch screens, where there is usually no keyboard (audit 2 SH-28).
 */
export function KbdHint({ children, className, onDark, announce }: { children: React.ReactNode; className?: string; onDark?: boolean; announce?: boolean }) {
  const apple = useModKeys();
  return (
    <kbd
      aria-hidden={!announce || undefined}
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
