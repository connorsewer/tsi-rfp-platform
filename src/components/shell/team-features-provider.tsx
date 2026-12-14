"use client";

import { createContext, useContext } from "react";

const Ctx = createContext(true);

export function TeamFeaturesProvider({ on, children }: { on: boolean; children: React.ReactNode }) {
  return <Ctx.Provider value={on}>{children}</Ctx.Provider>;
}

export const useTeamFeatures = () => useContext(Ctx);
