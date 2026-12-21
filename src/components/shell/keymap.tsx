"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from "react";
import { isSingleKey, parseKeys, type Chord } from "@/lib/keys/chord";
import { candidates, type Layer } from "@/lib/keys/resolve";
import { isLeaving } from "@/components/ui/leaving";
import { PREF_COOKIES, readPref, setPref } from "./prefs";

/**
 * D-100, docs/ui/interaction.md. The app's one keyboard listener. Pages, regions and the shell
 * register what their keys do with `useKeys`; this reads every keydown once and hands it to the
 * binding that owns it (resolve.ts has the order). The `?` sheet lists what is registered, so it
 * is always true for the page it opens on.
 */

export interface KeyBinding {
  /** As a Mac user reads them, in words: "j", "mod+enter", "shift+/", "g t". Several: "j | arrowdown". */
  keys: string;
  /** Shown in the `?` sheet. A binding without one works but isn't listed (an alias, an arrow). */
  label?: string;
  /** Return false to pass the key on to the next binding in line. */
  run: (e: KeyboardEvent) => boolean | void;
  enabled?: boolean;
  /** D-522: the binding only moves, opens, finds or closes, so a held act (D-100) keeps its Undo through it. Left out, it may write: a held act is written first. */
  moves?: boolean;
}

export interface KeysOptions {
  /** "page" by default. "region" and "ask" need `within`; so does anything inside a dialog or sheet. */
  layer?: Layer;
  within?: RefObject<HTMLElement | null>;
  /** The heading this set prints under in the `?` sheet: "Everywhere", "Today", "Draft › Answers". */
  group?: string;
}

export interface Entry {
  id: number;
  keys: string;
  label?: string;
  group: string;
  layer: Layer;
  order: number;
  enabled: boolean;
  within: RefObject<HTMLElement | null> | undefined;
  run: (e: KeyboardEvent) => boolean | void;
  moves: boolean;
}

const SEQUENCE_MS = 1200;

/** D-522: told just before a shortcut that may write runs, so a held act (D-100) is written first and the two land in order. */
const keyActListeners = new Set<() => void>();
export function onKeyAct(fn: () => void): () => void {
  keyActListeners.add(fn);
  return () => void keyActListeners.delete(fn);
}

class Registry {
  private entries = new Map<number, Entry>();
  private next = 1;
  private listeners = new Set<() => void>();
  private snapshot: Entry[] = [];
  /** WCAG 2.1.4: a person can turn off every binding that starts with a single character key. */
  singleKeys = true;

  add(e: Omit<Entry, "id" | "order">): number {
    const id = this.next++;
    this.entries.set(id, { ...e, id, order: id });
    this.changed();
    return id;
  }

  setSingleKeys(on: boolean) {
    if (on === this.singleKeys) return;
    this.singleKeys = on;
    this.changed();
  }

  remove(id: number) {
    if (this.entries.delete(id)) this.changed();
  }

  all(): Entry[] {
    return this.snapshot;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private changed() {
    this.snapshot = [...this.entries.values()];
    for (const fn of this.listeners) fn();
  }
}

const RegistryContext = createContext<Registry | null>(null);

const TEXT_INPUTS = new Set(["text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local", "month", "time", "week"]);

function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.tagName) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && TEXT_INPUTS.has((el as HTMLInputElement).type || "text");
}

/**
 * The topmost open dialog, sheet, menu or list popup: the last one in the document, since popups portal to the end of the body.
 * D-649: Base UI keeps a closed popup in the page for at least a frame, marked as leaving; it no longer owns the keyboard,
 * so Esc pressed just after a menu pick reaches the editor the pick opened.
 */
function topOverlay(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLElement>("[role=dialog],[role=alertdialog],[role=menu],[role=listbox][data-open]")].filter(
    (el) => el.getClientRects().length > 0 && !el.closest("[hidden]") && !isLeaving(el),
  );
  return open.at(-1) ?? null;
}

/** Mounted once, in the root layout: the only window keydown listener in the app. */
export function KeymapProvider({ children }: { children: React.ReactNode }) {
  const registry = useMemo(() => new Registry(), []);

  useEffect(() => {
    registry.setSingleKeys(readPref(PREF_COOKIES.singleKeys) !== "off");
  }, [registry]);

  useEffect(() => {
    let prefix: Chord[] = [];
    let prefixAt = 0;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing) return;
      if (prefix.length && Date.now() - prefixAt > SEQUENCE_MS) prefix = [];
      // Each binding with alternatives ("j | arrowdown") is tried as its own spec.
      const specs = registry.all().flatMap((b) =>
        b.keys
          .split("|")
          .map((keys) => keys.trim())
          .filter((keys) => registry.singleKeys || !isSingleKey(keys))
          .map((keys) => ({ keys, layer: b.layer, order: b.order, enabled: b.enabled, within: b.within?.current ?? null, entry: b })),
      );
      const found = candidates(e, specs, {
        overlay: topOverlay(),
        focus: document.activeElement,
        typing: typingIn(e.target),
        form: (e.target as HTMLElement | null)?.closest?.("form") ?? null,
        prefix,
      });
      for (const { binding, full } of found) {
        if (!full) continue;
        if (!binding.entry.moves) for (const fn of keyActListeners) fn();
        if (binding.entry.run(e) === false) continue;
        e.preventDefault();
        prefix = [];
        return;
      }
      if (found.some((c) => !c.full)) {
        prefix = [...prefix, ...parseKeys(found.find((c) => !c.full)!.binding.keys).slice(prefix.length, prefix.length + 1)];
        prefixAt = Date.now();
        return;
      }
      prefix = [];
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [registry]);

  return <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>;
}

/**
 * Registers a set of keys while the component is mounted. The functions may change every
 * render; the set re-registers only when its keys, labels or enabled flags change.
 */
export function useKeys(bindings: KeyBinding[], options: KeysOptions = {}) {
  const registry = useContext(RegistryContext);
  const latest = useRef(bindings);
  useEffect(() => {
    latest.current = bindings;
  });
  const { layer = options.within ? "region" : "page", within, group = "This page" } = options;
  const signature = bindings.map((b) => `${b.keys}\u0000${b.label ?? ""}\u0000${b.enabled !== false}\u0000${b.moves === true}`).join("\u0001");

  useEffect(() => {
    if (!registry) return;
    const ids = latest.current.map((b, i) =>
      registry.add({
        keys: b.keys,
        label: b.label,
        group,
        layer,
        enabled: b.enabled !== false,
        moves: b.moves === true,
        within,
        run: (e) => latest.current[i]?.run(e),
      }),
    );
    return () => ids.forEach((id) => registry.remove(id));
    // The signature stands for the bindings' keys, labels and enabled flags.
  }, [registry, signature, layer, within, group]);
}

/** What the `?` sheet lists: every labelled, enabled binding now registered, in mount order. */
export function useKeymapEntries(): Entry[] {
  const registry = useContext(RegistryContext);
  const empty = useMemo<Entry[]>(() => [], []);
  return useSyncExternalStore(
    registry?.subscribe ?? (() => () => {}),
    () => registry?.all() ?? empty,
    () => empty,
  );
}

/** The single-key switch on the `?` sheet, kept per browser in a cookie like the other shell preferences. */
export function useSingleKeys(): [boolean, (on: boolean) => void] {
  const registry = useContext(RegistryContext);
  const on = useSyncExternalStore(
    registry?.subscribe ?? (() => () => {}),
    () => registry?.singleKeys ?? true,
    () => true,
  );
  const set = (next: boolean) => {
    setPref(PREF_COOKIES.singleKeys, next ? "on" : "off");
    registry?.setSingleKeys(next);
  };
  return [on, set];
}
