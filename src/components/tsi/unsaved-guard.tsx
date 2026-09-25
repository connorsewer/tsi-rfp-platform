"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * Audit IX-25, U4. While an edit is unsaved, leaving asks first: a link click, J/K (through
 * `confirmLeave`), a reload or closing the tab. `leaves` says which URLs count as leaving;
 * by default any other path does, so a link that only opens a side panel doesn't ask.
 * The question is the app's own dialog (`LeaveConfirmHost`, mounted once in the root layout);
 * only a reload or closing the tab falls back to the browser's.
 */
const guards = new Set<string>();

let asking: { message: string; settle: (leave: boolean) => void } | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

function ask(message: string): Promise<boolean> {
  asking?.settle(false);
  return new Promise((resolve) => {
    asking = { message, settle: resolve };
    changed();
  });
}

function answer(leave: boolean) {
  const a = asking;
  asking = null;
  changed();
  a?.settle(leave);
}

/** For code that navigates on its own (J/K): true when nothing is unsaved or the person chose Discard. */
export function confirmLeave(): Promise<boolean> {
  const message = [...guards][0];
  return message ? ask(message) : Promise.resolve(true);
}

const otherPath = (to: URL) => to.pathname !== window.location.pathname;
/** A link the person already agreed to follow: its click goes through once. */
let passing: HTMLAnchorElement | null = null;

export function useUnsavedGuard(active: boolean, message: string, leaves: (to: URL) => boolean = otherPath) {
  useEffect(() => {
    if (!active) return;
    guards.add(message);
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture on the document runs before Next's Link handler; stopping here keeps the page.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      if (a === passing) {
        passing = null;
        return;
      }
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || !leaves(to)) return;
      e.preventDefault();
      e.stopPropagation();
      void ask(message).then((leave) => {
        if (!leave) return;
        passing = a;
        a.click();
      });
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      guards.delete(message);
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [active, message, leaves]);
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const current = () => asking?.message ?? null;

/** The one "leave without saving?" dialog. Discard leaves; Keep editing or Esc stays. */
export function LeaveConfirmHost() {
  const message = useSyncExternalStore(subscribe, current, () => null);
  return (
    <AlertDialog open={message !== null} onOpenChange={(open) => !open && answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{message}</AlertDialogTitle>
          <AlertDialogDescription>What you changed isn&rsquo;t saved yet.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <Button variant="destructive" onClick={() => answer(true)}>
            Discard
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Audit IX-09. A shortcut on the page stays out of an open sheet, dialog or palette. */
export function overlayOpen(own?: Element | null): boolean {
  return [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].some((d) => !own || !d.contains(own));
}
