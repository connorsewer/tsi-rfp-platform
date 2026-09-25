"use client";

import { createContext, useContext } from "react";
import { clientPolicyValue, type ClientPolicy, type ClientPolicyKey, type ClientPolicyValue } from "@/lib/policy/client-values";

/** D-090. Hands the server's current policy values to client components (lib/policy/client-values.ts). */
const Ctx = createContext<ClientPolicy | null>(null);

export function PolicyProvider({ values, children }: { values: ClientPolicy; children: React.ReactNode }) {
  return <Ctx.Provider value={values}>{children}</Ctx.Provider>;
}

export function usePolicy(key: ClientPolicyKey): ClientPolicyValue {
  return useContext(Ctx)?.[key] ?? clientPolicyValue(key);
}
