"use client";

import { createContext, useContext } from "react";
import { setTeamZone, teamZone } from "@/lib/time/zone";

const ZoneContext = createContext<string | null>(null);

/**
 * D-164. The zone this person reads times in, from the server (`viewerZone`), so the first
 * paint and the browser agree. It also hands the browser the team's zone, which every viewer
 * shares, for helpers that fall back to it. Only the browser takes it: the server holds the saved zone (D-436).
 */
export function ZoneProvider({ zone, team, children }: { zone: string; team: string; children: React.ReactNode }) {
  if (typeof window !== "undefined") setTeamZone(team);
  return <ZoneContext.Provider value={zone}>{children}</ZoneContext.Provider>;
}

/** The zone to show times in here: the person's own, else the team's. */
export function useZone(): string {
  return useContext(ZoneContext) ?? teamZone();
}
