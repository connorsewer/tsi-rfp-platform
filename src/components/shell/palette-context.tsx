"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";

/** An act the current page offers in ⌘K ("Approve answer"). `run` does what the page's own button does. */
export interface PaletteAct {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

interface PaletteContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  acts: PaletteAct[];
  register: (owner: string, acts: PaletteAct[]) => void;
  unregister: (owner: string) => void;
}

const PaletteContext = createContext<PaletteContextValue | null>(null);

export function PaletteProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [byOwner, setByOwner] = useState<Record<string, PaletteAct[]>>({});
  const register = useCallback((owner: string, acts: PaletteAct[]) => setByOwner((m) => ({ ...m, [owner]: acts })), []);
  const unregister = useCallback(
    (owner: string) =>
      setByOwner((m) => {
        const next = { ...m };
        delete next[owner];
        return next;
      }),
    [],
  );
  const acts = useMemo(() => Object.values(byOwner).flat(), [byOwner]);
  const value = useMemo(() => ({ open, setOpen, acts, register, unregister }), [open, acts, register, unregister]);
  return <PaletteContext.Provider value={value}>{children}</PaletteContext.Provider>;
}

export function usePalette() {
  const ctx = useContext(PaletteContext);
  if (!ctx) throw new Error("usePalette needs PaletteProvider");
  return ctx;
}

/**
 * Offers a page's acts in ⌘K while the component is mounted. Pass only the acts that are
 * available right now. The list re-registers when an id, label or shortcut changes; `run`
 * always calls the latest closure, so callers needn't memoize. Outside the shell (the
 * review link page) this does nothing.
 */
export function usePaletteActs(acts: PaletteAct[]) {
  const ctx = useContext(PaletteContext);
  const owner = useId();
  const latest = useRef(acts);
  useEffect(() => {
    latest.current = acts;
  });
  const register = ctx?.register;
  const unregister = ctx?.unregister;
  const signature = acts.map((a) => `${a.id}\u0000${a.label}\u0000${a.shortcut ?? ""}`).join("\u0001");
  useEffect(() => {
    if (!register) return;
    const shown = signature ? signature.split("\u0001").map((row) => row.split("\u0000")) : [];
    register(
      owner,
      shown.map(([id, label, shortcut]) => ({ id, label, shortcut: shortcut || undefined, run: () => latest.current.find((a) => a.id === id)?.run() })),
    );
  }, [register, owner, signature]);
  useEffect(() => () => unregister?.(owner), [unregister, owner]);
}
