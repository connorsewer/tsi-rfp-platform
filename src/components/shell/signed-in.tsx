"use client";

import { createContext, useContext } from "react";

/**
 * D-089. The signed-in person's name, for every "Records as …" line. Acts record whoever is
 * signed in (`acting()`), so the line reads the same name instead of trusting a page's prop.
 */
const Ctx = createContext<string | null>(null);

export function SignedInProvider({ name, children }: { name: string; children: React.ReactNode }) {
  return <Ctx.Provider value={name}>{children}</Ctx.Provider>;
}

/** The name an act records as: the signed-in person, else the page's own (review links, tests). */
export function Recorder({ fallback }: { fallback: string }) {
  return <>{useRecorder(fallback)}</>;
}

/** The same name as `Recorder`, for a part that draws more than the text (the avatar beside "Records as"). */
export function useRecorder(fallback: string): string {
  return useContext(Ctx) ?? fallback;
}
