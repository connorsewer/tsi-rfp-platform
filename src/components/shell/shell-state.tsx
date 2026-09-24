"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import type { ShellState } from "@/lib/shell/state";

const Ctx = createContext<ShellState | null>(null);

const JOB_POLL_MS = 4000;

/**
 * Audit T-08. The root layout renders the shell state once and again on router.refresh();
 * a client navigation doesn't re-render it, so the shell fetches the new path's state here.
 * While a job runs, it polls so the tray clears when the job does.
 */
export function ShellStateProvider({ initial, children }: { initial: ShellState; children: React.ReactNode }) {
  const [state, setState] = useState(initial);
  const [from, setFrom] = useState(initial);
  const pathname = usePathname();

  // A refresh after an act re-renders the layout with fresh values: take them.
  if (from !== initial) {
    setFrom(initial);
    setState(initial);
  }

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/shell?path=${encodeURIComponent(pathname)}`, { cache: "no-store" });
        if (r.ok && live) setState((await r.json()) as ShellState);
      } catch {
        // Offline or restarting: keep what we have.
      }
    };
    if (pathname !== state.path) void load();
    if (!state.jobs.length) return () => void (live = false);
    const t = window.setInterval(load, JOB_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [pathname, state.path, state.jobs.length]);

  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export function useShellState(): ShellState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useShellState outside ShellStateProvider");
  return s;
}
