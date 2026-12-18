"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-cache";
import { focusWhenReady } from "@/components/shell/focus";
import { onKeyAct, useKeys } from "@/components/shell/keymap";

/**
 * D-100, docs/ui/interaction.md "Undo". One Undo for the whole app, two ways to keep it:
 *
 * - **Held.** A record that moves the person on (Today's acts, Approve and next in Write) waits
 *   UNDO_MS on this device before it's written. The screen moves at once, as if it were written;
 *   Undo cancels it, so nothing reaches the record and nothing needs reversing. It is written
 *   straight away if another act is held, if the tab is hidden, or if the page is about to unload.
 * - **Reversed.** A change that has to be written at once (a bulk library change that reports
 *   counts) is written, and Undo writes a reversing record where the domain has one (D-049).
 *
 * Both show the same toast, the same "Undo" button and answer ⌘Z. After Undo the person lands
 * back on what they did, with what they had entered put back (`useRestore`).
 */

export const UNDO_MS = 6_000;
/** How long a toast with an Undo button stays, unless the act sets its own length. */
export const UNDO_TOAST_MS = 10_000;

export interface Result {
  ok: boolean;
  message: string;
}

export interface Held<D = unknown> {
  /** What the act is about, unique while it's held: "act:<id>", "answer:<id>". Rows with this key hide while held. */
  key: string;
  /** Past tense, the act and its object: "Recorded pursue decision for SGI". */
  message: string;
  /** Writes the record. Runs once, after UNDO_MS or sooner. */
  commit: () => Promise<Result>;
  /** Where Undo takes the person, when not already there. */
  back?: string;
  /** What the form held, given back to `useRestore(key)` after Undo or a failed write. */
  data?: D;
  /** After a successful write. The page refreshes either way. */
  onCommitted?: (r: Result) => void;
}

export interface Reversible {
  message: string;
  undo: () => Promise<Result>;
  back?: string;
  duration?: number;
}

interface Pending {
  held: Held;
  timer: ReturnType<typeof setTimeout>;
  toastId: string | number;
}

class UndoStore {
  pending = new Map<string, Pending>();
  restores = new Map<string, unknown>();
  private restorers = new Map<string, (data: unknown) => void>();
  private listeners = new Set<() => void>();
  private keys: string[] = [];
  last: (() => void) | null = null;
  /** The Undo ⌘Z runs now. */
  setLast(fn: (() => void) | null) {
    this.last = fn;
  }
  /** Clears ⌘Z's Undo, when it is still `fn` (or any, without one). */
  clearLast(fn?: () => void) {
    if (!fn || this.last === fn) this.last = null;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  heldKeys = () => this.keys;
  changed() {
    this.keys = [...this.pending.keys()];
    for (const fn of this.listeners) fn();
  }
  /** Hands `data` to the form for `key` now if it's mounted, or when it mounts. */
  restore(key: string, data: unknown) {
    const fn = this.restorers.get(key) ?? [...this.restorers].find(([k]) => k.endsWith("*") && key.startsWith(k.slice(0, -1)))?.[1];
    if (fn) fn(data);
    else this.restores.set(key, data);
  }
  /** `key` may end in "*" to take every key that starts with it ("answer:*"). */
  register(key: string, fn: (data: unknown) => void) {
    this.restorers.set(key, fn);
    const waiting = [...this.restores.keys()].find((k) => k === key || (key.endsWith("*") && k.startsWith(key.slice(0, -1))));
    if (waiting !== undefined) {
      const data = this.restores.get(waiting);
      this.restores.delete(waiting);
      fn(data);
    }
    return () => {
      if (this.restorers.get(key) === fn) this.restorers.delete(key);
    };
  }
}

interface Api {
  store: UndoStore;
  hold: <D>(held: Held<D>) => void;
  offer: (r: Reversible) => void;
  flush: () => Promise<void>;
}

const UndoContext = createContext<Api | null>(null);

export function UndoProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const store = useMemo(() => new UndoStore(), []);

  const goBack = useCallback(
    (back: string | undefined, key: string | null, data: unknown) => {
      if (key) store.restore(key, data);
      const here = () => `${window.location.pathname}${window.location.search}`;
      if (back && here() !== back) router.replace(back, { scroll: false });
      // Focus rule 5: back on the act, at its first field (or its act button), once the page has it.
      focusWhenReady(
        () => {
          const first = document.querySelector<HTMLElement>(
            "[data-act-form] :is(input:not([type=hidden]),textarea,select,[role=combobox],[role=radio]), [data-primary-act]",
          );
          // In a radio group, the picked choice rather than the first.
          const radio = first as HTMLInputElement | null;
          if (radio?.type === "radio" && !radio.checked) return radio.form?.querySelector<HTMLElement>(`input[type=radio][name="${radio.name}"]:checked`) ?? first;
          return first;
        },
        { ready: () => !back || here() === back },
      );
    },
    [router, store],
  );

  const write = useCallback(
    async (key: string) => {
      const p = store.pending.get(key);
      if (!p) return;
      clearTimeout(p.timer);
      store.pending.delete(key);
      toast.dismiss(p.toastId);
      store.changed();
      if (!store.pending.size) store.clearLast();
      let r: Result;
      try {
        r = await p.held.commit();
      } catch {
        r = { ok: false, message: "That did not save. Check your connection and try again." };
      }
      if (r.ok) p.held.onCommitted?.(r);
      else
        toast.error(r.message, {
          duration: 10_000,
          action: { label: "Open", onClick: () => goBack(p.held.back, p.held.key, p.held.data) },
        });
      clearEvidenceCache();
      router.refresh();
    },
    [store, router, goBack],
  );

  const flush = useCallback(async () => {
    await Promise.all([...store.pending.keys()].map((k) => write(k)));
  }, [store, write]);

  const hold = useCallback(
    <D,>(held: Held<D>) => {
      // One act waits at a time: an earlier one is written now, so Undo always means the last act.
      for (const k of [...store.pending.keys()]) if (k !== held.key) void write(k);
      const undo = () => {
        const p = store.pending.get(held.key);
        if (!p) return;
        clearTimeout(p.timer);
        store.pending.delete(held.key);
        toast.dismiss(p.toastId);
        store.changed();
        store.clearLast();
        toast("Undone. Nothing was recorded.", { duration: 2_500 });
        goBack(held.back, held.key, held.data);
      };
      const toastId = toast(held.message, { duration: UNDO_MS + 1_000, action: { label: "Undo", onClick: undo } });
      store.pending.set(held.key, { held: held as Held, toastId, timer: setTimeout(() => void write(held.key), UNDO_MS) });
      store.setLast(undo);
      store.changed();
    },
    [store, write, goBack],
  );

  const offer = useCallback(
    (r: Reversible) => {
      // An act that offers Undo has just written.
      clearEvidenceCache();
      let used = false;
      const undo = () => {
        if (used) return;
        used = true;
        store.clearLast();
        toast.dismiss(id);
        void r.undo().then((u) => {
          if (!u.ok) return void toast.error(u.message);
          toast(u.message, { duration: 2_500 });
          goBack(r.back, null, null);
          clearEvidenceCache();
          router.refresh();
        });
      };
      const duration = r.duration ?? UNDO_TOAST_MS;
      const id = toast(r.message, { duration, action: { label: "Undo", onClick: undo } });
      store.setLast(undo);
      setTimeout(() => store.clearLast(undo), duration);
    },
    [store, router, goBack],
  );

  // A held act is written before the tab goes to the background or the page unloads.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const unload = (e: BeforeUnloadEvent) => {
      if (!store.pending.size) return;
      void flush();
      e.preventDefault();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("beforeunload", unload);
    };
  }, [store, flush]);

  // A press that can write writes the held act first (D-522). Next sends server actions one at a time, in the order they
  // start, so the held act lands before the act pressed: an Accept, then a Save on the same answer, or a Reject, then
  // Accept all, land in that order. A press that only moves or opens keeps Undo: a link (the provider lives in the shell,
  // and leaving the page writes it), a tab, a control that opens a menu or a fold, and a shortcut that only moves
  // (`onlyMoves`). The toast's own Undo is not a press elsewhere, nor is Cmd+Z. It listens for click, not pointerdown:
  // a flush on pointerdown refreshes the page before mouseup, the next card can move under the pointer, and the second
  // press is lost. Click still runs before the pressed control's own handler, so the held act still starts first.
  useEffect(() => {
    const WRITES =
      "button:not([aria-expanded]):not([aria-haspopup]):not([role=tab]), [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=switch], [role=checkbox], input[type=submit], input[type=checkbox], input[type=radio]";
    const writes = (t: EventTarget | null) => t instanceof Element && !t.closest("[data-sonner-toaster]") && t.closest(WRITES) !== null;
    const press = (e: Event) => {
      if (store.pending.size && (e.type === "submit" ? !(e.target instanceof Element && e.target.closest("[data-sonner-toaster]")) : writes(e.target))) void flush();
    };
    const key = (e: KeyboardEvent) => {
      if (store.pending.size && (e.key === "Enter" || e.key === " ") && !e.metaKey && !e.ctrlKey && !e.altKey && writes(e.target)) void flush();
    };
    const off = onKeyAct(() => {
      if (store.pending.size) void flush();
    });
    document.addEventListener("click", press, true);
    document.addEventListener("submit", press, true);
    document.addEventListener("keydown", key, true);
    return () => {
      off();
      document.removeEventListener("click", press, true);
      document.removeEventListener("submit", press, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [store, flush]);

  useKeys(
    [
      {
        keys: "mod+z", moves: true,
        label: "Undo the last act",
        run: () => {
          if (!store.last) return false;
          store.last();
        },
      },
    ],
    { layer: "global", group: "Everywhere" },
  );

  const api = useMemo(() => ({ store, hold, offer, flush }), [store, hold, offer, flush]);
  return <UndoContext.Provider value={api}>{children}</UndoContext.Provider>;
}

const noop: Api = {
  store: new UndoStore(),
  hold: (h) => void h.commit(),
  offer: (r) => void toast(r.message),
  flush: async () => {},
};

export function useUndo(): Pick<Api, "hold" | "offer" | "flush"> {
  return useContext(UndoContext) ?? noop;
}

export function useHeldKeys(): string[] {
  const { store } = useContext(UndoContext) ?? noop;
  return useSyncExternalStore(store.subscribe, store.heldKeys, () => EMPTY);
}

/** True while `key` is held: its row hides, as if the record were already written. */
export function useHeld(key: string): boolean {
  return useHeldKeys().includes(key);
}
const EMPTY: string[] = [];

/** A form takes back what it held after Undo, or after its write failed. `key` may end in "*" for a family of keys. */
export function useRestore<D>(key: string | null, apply: (data: D) => void) {
  const { store } = useContext(UndoContext) ?? noop;
  const latest = useRef(apply);
  useEffect(() => {
    latest.current = apply;
  });
  useEffect(() => {
    if (!key) return;
    return store.register(key, (d) => latest.current(d as D));
  }, [store, key]);
}

export function HideWhileHeld({ id, children }: { id: string; children: React.ReactNode }) {
  return useHeld(id) ? null : children;
}
