"use client";

import { useQueryState } from "nuqs";
import { useEffect } from "react";
import { typingIn } from "@/components/library/keys";
import { usePaletteActs } from "@/components/shell/palette-context";
import { scrollBehavior } from "@/lib/shell/motion";

function sections(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-section]")];
}

function jumpToForm(): boolean {
  const form = document.getElementById("pursue-form");
  if (!form) return false;
  form.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  form.querySelector<HTMLElement>("input:not([type=hidden]),select,textarea,button")?.focus({ preventScroll: true });
  return true;
}

/**
 * decide.md Keyboard. J and K move between the numbered sections, D jumps to the pursue
 * form, E opens the focused section's evidence. 1 to 5 and ⌘↵ belong to the form itself.
 */
export function DecideKeys({ hasForm }: { hasForm: boolean }) {
  const [, setEv] = useQueryState("ev");

  usePaletteActs(hasForm ? [{ id: "decide.form", label: "Record the pursue decision", shortcut: "D", run: () => void jumpToForm() }] : []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("form")) return;
      const key = e.key.toLowerCase();
      if (key === "d") {
        if (jumpToForm()) e.preventDefault();
        return;
      }
      const list = sections();
      if (!list.length) return;
      const at = list.findIndex((s) => s === document.activeElement || s.contains(document.activeElement));
      if (key === "j" || key === "k") {
        e.preventDefault();
        const next = at < 0 ? (key === "j" ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)));
        // The full package is folded while an act waits; walking into it opens it.
        const fold = list[next].closest("details");
        if (fold && !fold.open) fold.open = true;
        list[next].focus({ preventScroll: true });
        list[next].scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
      } else if (key === "e" && at >= 0) {
        const ev = list[at].dataset.ev;
        if (ev) {
          e.preventDefault();
          void setEv(ev);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setEv]);

  return null;
}
