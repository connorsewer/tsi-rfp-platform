"use client";

import { createContext, useContext } from "react";
import { clientPolicyValue, type ClientPolicy, type ClientPolicyKey } from "@/lib/policy/client-values";

/** D-090. Hands the server's current policy values to client components (lib/policy/client-values.ts). */
const Ctx = createContext<ClientPolicy | null>(null);

export function PolicyProvider({ values, children }: { values: ClientPolicy; children: React.ReactNode }) {
  return <Ctx.Provider value={values}>{children}</Ctx.Provider>;
}

export function usePolicy<K extends ClientPolicyKey>(key: K): ClientPolicy[K] {
  return useContext(Ctx)?.[key] ?? clientPolicyValue(key);
}

/** D-619. Whether the team features show, as the server holds the switch. */
export const useTeamFeatures = (): boolean => usePolicy("team_features").value;
