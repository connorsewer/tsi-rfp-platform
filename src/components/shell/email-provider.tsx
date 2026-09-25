"use client";

import { createContext, useContext } from "react";

/** D-142. Whether the app emails the links it makes, so a form can say so before the act. */
const Ctx = createContext(false);

export function EmailProvider({ on, children }: { on: boolean; children: React.ReactNode }) {
  return <Ctx.Provider value={on}>{children}</Ctx.Provider>;
}

export const useEmailOn = () => useContext(Ctx);
