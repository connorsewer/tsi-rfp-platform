"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useKeys } from "@/components/shell/keymap";
import { useHeldKeys } from "@/components/shell/undo";
import { activatable } from "@/components/library/keys";

/**
 * Today's keys (today.md Keyboard, docs/ui/interaction.md): J/K (or ↑/↓ in the queue) move, ↵ focuses the
 * form, ⌘↵ runs the primary act, O opens the act in its stage, 1/2/3 switch views. Renders nothing.
 */
export function TodayKeys({ hrefs, selectedIndex, openHref, views }: { hrefs: string[]; selectedIndex: number; openHref: string | null; views: [string, string, string] }) {
  const router = useRouter();

  useEffect(() => {
    const row = document.querySelector<HTMLElement>('[data-queue] [aria-current="true"]');
    row?.scrollIntoView({ block: "nearest" });
    // When the queue has focus, focus follows the selection (one tab stop, arrows move).
    if (row && document.activeElement?.closest("[data-queue]")) row.focus({ preventScroll: true });
  }, [selectedIndex]);

  const held = useHeldKeys();
  const move = (step: number) => {
    // An act held for Undo has already left the queue on screen; J and K step over it.
    let next = selectedIndex + step;
    while (next >= 0 && next < hrefs.length && held.includes(`act:${new URL(hrefs[next], "http://x").searchParams.get("act")}`)) next += step;
    if (next < 0 || next >= hrefs.length) return false;
    router.replace(hrefs[next], { scroll: false });
  };
  // Arrows move only from the queue itself, so they keep scrolling the page and working in forms elsewhere.
  const inQueue = (e: KeyboardEvent) => !!(e.target as HTMLElement | null)?.closest?.("[data-queue]");

  useKeys(
    [
      {
        keys: "mod+enter",
        label: "Record the open act",
        run: (e) => {
          // ⌘↵ in Today's Ask field is the field's, never the open act's.
          if ((e.target as HTMLElement | null)?.closest?.("[data-ask-foot]")) return false;
          const primary = document.querySelector<HTMLButtonElement>("[data-primary-act]");
          if (!primary || primary.disabled) return false;
          primary.click();
        },
      },
      { keys: "j", moves: true, label: "Next act", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous act", run: () => move(-1) },
      { keys: "arrowdown", moves: true, run: (e) => (inQueue(e) ? move(1) : false) },
      { keys: "arrowup", moves: true, run: (e) => (inQueue(e) ? move(-1) : false) },
      {
        keys: "enter",
        moves: true,
        label: "Go to the act's form",
        run: (e) => {
          // Enter on a link or button belongs to that control, never to the queue.
          if (activatable(e.target)) return false;
          const field = document.querySelector<HTMLElement>(
            "[data-act-form] input:not([type=hidden]), [data-act-form] select, [data-act-form] textarea, [data-primary-act]",
          );
          if (!field) return false;
          field.focus();
        },
      },
      { keys: "o", moves: true, label: "Open the act in its stage", enabled: !!openHref, run: () => void (openHref && router.push(openHref)) },
      ...views.map((href, i) => ({ keys: String(i + 1), label: i === 0 ? "Needs me, Waiting, Done today (1 to 3)" : undefined, run: () => router.replace(href, { scroll: false }) })),
    ],
    { group: "Today" },
  );

  return null;
}
