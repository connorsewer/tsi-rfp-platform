"use client";

import { createContext, useContext } from "react";
import { clientPolicyValue, type ClientPolicy, type ClientPolicyKey } from "@/lib/policy/client-values";
import { useSteady } from "@/components/tsi/use-steady";

/** D-090. Hands the server's current policy values to client components (lib/policy/client-values.ts). The values keep their object while unchanged, so a refresh after an act does not draw every link again (D-636). */
const Ctx = createContext<ClientPolicy | null>(null);

export function PolicyProvider({ values, children }: { values: ClientPolicy; children: React.ReactNode }) {
  return <Ctx.Provider value={useSteady(values)}>{children}</Ctx.Provider>;
}

export function usePolicy<K extends ClientPolicyKey>(key: K): ClientPolicy[K] {
  return useContext(Ctx)?.[key] ?? clientPolicyValue(key);
}

/** D-619. Whether the team features show, as the server holds the switch. */
export const useTeamFeatures = (): boolean => usePolicy("team_features").value;
