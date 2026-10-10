import type { Principal } from "@/lib/actions/principal";
import { cspMode } from "@/lib/shell/csp";

/**
 * WO-ask step 1. Whether Ask's tab is in the dock: `ASK=on`, off by default. Ask ships dark, and it
 * comes on only with `CSP=enforce` too, so a conversation that read a buyer's file can't send
 * anything on the page to another site.
 */
export function askOn(ask = process.env.ASK, csp = process.env.CSP): boolean {
  return ask === "on" && cspMode(csp) === "enforce";
}

/**
 * WO-ask step 2. Whether Ask may act: its do and show tools, and presses on its cards. `ASK_ACTS=on`
 * on top of `askOn`, off by default, so turning Ask on to read can never turn on its writes. It
 * stays off in production until staging (D-104) has run it: an agent that changes records meets
 * the staging copy first.
 */
export function askActsOn(acts = process.env.ASK_ACTS, ask = process.env.ASK, csp = process.env.CSP): boolean {
  return acts === "on" && askOn(ask, csp);
}

/** Whether Ask may act for this person at all: its acts are on, and they can write. */
export const mayAct = (principal: Pick<Principal, "role">) => askActsOn() && (principal.role === "writer" || principal.role === "super_admin");

/**
 * WO-ask step 2, oversight's decision B. In a conversation that read text from outside TSI (marked),
 * Ask's acts still run, each event saying so. `ASK_ACTS_MARKED=cards`, off by default, is the
 * fallback: there, every act goes on a card the person presses instead.
 */
export function markedActsOnCards(mode = process.env.ASK_ACTS_MARKED): boolean {
  return mode === "cards";
}

/**
 * Ask, Drawn (generative UI slice 1). Whether Ask may show a list it read as a table the app draws
 * (`ask_show`): `ASK_BLOCKS=on` on top of `askOn`, off by default. A table is a read, so it doesn't
 * wait on ASK_ACTS: turning it on shows tables to everyone who uses Ask.
 */
export function askBlocksOn(blocks = process.env.ASK_BLOCKS, ask = process.env.ASK, csp = process.env.CSP): boolean {
  return blocks === "on" && askOn(ask, csp);
}

/** What Ask may do on this site, for Settings › System: nothing, read, or act; where a marked conversation's acts go; and whether it shows tables. */
export interface AskMode {
  mode: "off" | "reads" | "acts";
  marked: "run" | "cards";
  blocks: boolean;
}

export function askMode(acts = process.env.ASK_ACTS, ask = process.env.ASK, csp = process.env.CSP, marked = process.env.ASK_ACTS_MARKED, blocks = process.env.ASK_BLOCKS): AskMode {
  return { mode: askActsOn(acts, ask, csp) ? "acts" : askOn(ask, csp) ? "reads" : "off", marked: markedActsOnCards(marked) ? "cards" : "run", blocks: askBlocksOn(blocks, ask, csp) };
}

/** The sentence Settings › System says about Ask's switches: what it does now, and what turns on the next thing. */
export function askModeLine({ mode, marked, blocks }: AskMode): string {
  if (mode === "off") return "Ask is off on this site. It comes on with ASK=on and CSP=enforce.";
  const tables = blocks ? " It shows the lists it reads as tables the app draws (ASK_BLOCKS=on)." : " Its tables come on with ASK_BLOCKS=on.";
  if (mode === "reads") return `Ask reads and answers, and changes nothing. Its changes come on with ASK_ACTS=on, once staging has run them.${tables}`;
  return `Ask makes the changes people ask it for (ASK_ACTS=on): one Undo this turn can reverse runs, and every other goes on a card the person presses. ${
    marked === "cards" ? "In a conversation that read text from outside TSI, every change goes on a card (ASK_ACTS_MARKED=cards)." : "In a conversation that read text from outside TSI, its changes still run, and each says so on the record."
  }${tables}`;
}
