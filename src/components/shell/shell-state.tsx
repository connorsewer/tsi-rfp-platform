"use client";

import { useRouter } from "next/navigation";
import { useAddress } from "@/components/shell/address";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ShellState } from "@/lib/shell/state";

const Ctx = createContext<ShellState | null>(null);
const ReloadCtx = createContext<() => void>(() => {});

const JOB_POLL_MS = 4000;
/** A shell read that takes longer than this is dropped; the next one starts after the usual wait. */
const SHELL_READ_LIMIT_MS = 30_000;
/** How long after a page drawn with the rail's held acts (`railHeld`) the shell reads its state again: by then the server has worked them out. */
export const RAIL_HELD_READ_MS = 1000;

/**
 * The root layout renders the shell state once and again on router.refresh();
 * a client navigation doesn't re-render it, so the shell fetches the new path's state here.
 * While a job runs, it polls so the tray clears when the job does. When one finishes, the
 * page refreshes too: a job writes after its action returned, so the page on screen is older
 * than its data (extraction, drafting, checks moving stages and acts).
 *
 * It polls while one of the person's Ask turns runs too, and asks how the turn it saw running
 * came out (`turn`), so the shell can say so while Ask isn't in front. A turn ending refreshes
 * nothing: Ask's answer is in Ask, and the page's own acts went through presses.
 */
export function ShellStateProvider({ initial, children }: { initial: ShellState; children: React.ReactNode }) {
  const [state, setState] = useState(initial);
  const [from, setFrom] = useState(initial);
  const pathname = useAddress();
  const router = useRouter();
  const running = useRef({ path: initial.path, count: initial.jobs.length });
  const reloaded = useRef(0);
  // The Ask turn last seen running, until a reply says how it ended.
  const watching = useRef<string | null>(initial.askRunning?.turn_id ?? null);
  const askTurn = state.askRunning?.turn_id ?? null;
  useEffect(() => {
    if (askTurn) watching.current = askTurn;
  }, [askTurn]);

  // A refresh after an act re-renders the layout with fresh values: take them.
  if (from !== initial) {
    setFrom(initial);
    setState(initial);
  }

  useEffect(() => {
    const was = running.current;
    running.current = { path: state.path, count: state.jobs.length };
    // Same page, fewer jobs: one finished. A new page lists its own jobs, which isn't a finish.
    if (state.path === was.path && state.jobs.length < was.count) router.refresh();
  }, [state.path, state.jobs.length, router]);

  // Reads this page's state again now, as a client navigation would: after Ask closes, so its button's dot is current.
  const [asked, setAsked] = useState(0);
  const reload = useCallback(() => setAsked((n) => n + 1), []);

  // After an act the layout draws the rail from the acts held from before it (railActs), and works them out
  // again after the response. Read once more then, so the Today count and "Your RFPs" catch up without a move.
  const held = state.railHeld;
  useEffect(() => {
    if (!held) return;
    const t = window.setTimeout(reload, RAIL_HELD_READ_MS);
    return () => window.clearTimeout(t);
  }, [held, state, reload]);

  // D-467: the next read starts only after the last one has landed, as `useRefreshWhile` does for
  // pages. On a clock, a slow answer let reads overlap and pile up on the server (live, 10 Nov 2026).
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let stop: AbortController | undefined;
    const polling = state.jobs.length > 0 || askTurn !== null;
    const load = async () => {
      stop = new AbortController();
      const gaveUp = window.setTimeout(() => stop?.abort(), SHELL_READ_LIMIT_MS);
      try {
        const watch = watching.current;
        const r = await fetch(`/api/shell?path=${encodeURIComponent(pathname)}${watch ? `&turn=${encodeURIComponent(watch)}` : ""}`, { cache: "no-store", signal: stop.signal });
        if (!r.ok || !live) return;
        const next = (await r.json()) as ShellState;
        if (!live) return;
        if (next.askEnded?.turn_id === watch) watching.current = next.askRunning?.turn_id ?? null;
        setState(next);
      } catch {
        // Offline, restarting or too slow: keep what we have.
      } finally {
        window.clearTimeout(gaveUp);
        if (live && polling) timer = window.setTimeout(load, JOB_POLL_MS);
      }
    };
    if (pathname !== state.path || asked > reloaded.current) {
      reloaded.current = asked;
      void load();
    } else if (polling) {
      timer = window.setTimeout(load, JOB_POLL_MS);
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
      stop?.abort();
    };
  }, [pathname, state.path, state.jobs.length, askTurn, asked]);

  return (
    <ReloadCtx.Provider value={reload}>
      <Ctx.Provider value={state}>{children}</Ctx.Provider>
    </ReloadCtx.Provider>
  );
}

export function useShellReload(): () => void {
  return useContext(ReloadCtx);
}

export function useShellState(): ShellState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useShellState outside ShellStateProvider");
  return s;
}

/** For a part that also renders outside the shell (a page header in a test): null there. */
export function useOptionalShellState(): ShellState | null {
  return useContext(Ctx);
}
