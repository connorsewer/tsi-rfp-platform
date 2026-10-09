import { cspMode } from "@/lib/shell/csp";

/**
 * WO-ask step 1. Whether Ask's tab is in the dock: `ASK=on`, off by default. Ask ships dark, and it
 * comes on only with `CSP=enforce` too, so a conversation that read a buyer's file can't send
 * anything on the page to another site.
 */
export function askOn(ask = process.env.ASK, csp = process.env.CSP): boolean {
  return ask === "on" && cspMode(csp) === "enforce";
}
