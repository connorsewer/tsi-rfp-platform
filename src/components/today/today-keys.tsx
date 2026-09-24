"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

function typingIn(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** Enter on a link or button belongs to that control, never to the queue. */
function onControl(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el?.closest?.("a[href], button, summary, [role=button], [role=link], [role=menuitem], [role=radio], [role=tab], [role=option]");
}

/**
 * Today's keys (today.md Keyboard): J/K move, ↵ focuses the form, ⌘↵ runs the
 * primary act, O opens the act in its stage, 1/2/3 switch views. The shell owns
 * `?`, `[` and ⌘\. Renders nothing.
 */
export function TodayKeys({ hrefs, selectedIndex, openHref, views }: { hrefs: string[]; selectedIndex: number; openHref: string | null; views: [string, string, string] }) {
  const router = useRouter();

  useEffect(() => {
    document.querySelector('[data-queue] [aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector("[role=dialog]")) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "Enter") {
        const primary = document.querySelector<HTMLElement>("[data-primary-act]");
        if (primary && !(primary as HTMLButtonElement).disabled) {
          e.preventDefault();
          primary.click();
        }
        return;
      }
      if (mod || e.altKey || typingIn(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "j" || key === "k") {
        const next = selectedIndex + (key === "j" ? 1 : -1);
        if (next >= 0 && next < hrefs.length) {
          e.preventDefault();
          router.replace(hrefs[next], { scroll: false });
        }
      } else if (e.key === "Enter" && !onControl(e.target)) {
        const field = document.querySelector<HTMLElement>(
          "[data-act-form] input:not([type=hidden]), [data-act-form] select, [data-act-form] textarea, [data-primary-act]",
        );
        if (field) {
          e.preventDefault();
          field.focus();
        }
      } else if (key === "o" && openHref) {
        e.preventDefault();
        router.push(openHref);
      } else if (e.key === "1" || e.key === "2" || e.key === "3") {
        e.preventDefault();
        router.replace(views[Number(e.key) - 1], { scroll: false });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hrefs, selectedIndex, openHref, views, router]);

  return null;
}
