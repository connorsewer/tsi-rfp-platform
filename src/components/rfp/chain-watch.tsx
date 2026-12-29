"use client";

import { createContext, useContext } from "react";
import { useRefreshWhile } from "@/components/shell/use-refresh-while";

/** D-557: is the status line watching this RFP's drafting and checks? Opening another question draws the page, not the layout, so a page can show a run the line does not know of. The next read draws the line, which takes over. */
const WatchContext = createContext(false);

export function ChainWatch({ on, children }: { on: boolean; children: React.ReactNode }) {
  return <WatchContext.Provider value={on}>{children}</WatchContext.Provider>;
}

export function RefreshUnwatched({ active }: { active: boolean }) {
  const watched = useContext(WatchContext);
  useRefreshWhile(active && !watched);
  return null;
}
