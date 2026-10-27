"use client";

import { createContext, useContext } from "react";

/**
 * Inside a closed RFP every page reads as a record. The RFP layout says so once;
 * client parts that offer acts (`useCanWrite`) and the "Only writers …" lines (`WhoCan`) read it,
 * so a writer sees neither an act nor a line about who could take one.
 */
const RecordContext = createContext(false);
/** D-300: the RFP's submission deadline as an instant, for a quiet line when an expert's due falls after it. */
const DeadlineContext = createContext<string | null>(null);

export function RecordFrame({ closed, deadline = null, children }: { closed: boolean; deadline?: string | null; children: React.ReactNode }) {
  return (
    <RecordContext.Provider value={closed}>
      <DeadlineContext.Provider value={deadline}>{children}</DeadlineContext.Provider>
    </RecordContext.Provider>
  );
}

export const useRecordFrame = (): boolean => useContext(RecordContext);

/** The RFP's deadline (an ISO instant) inside its pages, else null. */
export const useRfpDeadline = (): string | null => useContext(DeadlineContext);
