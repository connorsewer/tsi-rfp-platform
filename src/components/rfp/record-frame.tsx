"use client";

import { createContext, useContext } from "react";

/**
 * Design audit B8: inside a closed RFP every page reads as a record. The RFP layout says so once;
 * client parts that offer acts (`useCanWrite`) and the "Only writers …" lines (`WhoCan`) read it,
 * so a writer sees neither an act nor a line about who could take one.
 */
const RecordContext = createContext(false);

export function RecordFrame({ closed, children }: { closed: boolean; children: React.ReactNode }) {
  return <RecordContext.Provider value={closed}>{children}</RecordContext.Provider>;
}

export const useRecordFrame = (): boolean => useContext(RecordContext);
