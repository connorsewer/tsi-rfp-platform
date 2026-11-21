import { ACTION_GATES } from "./action-gates";
import type { GateKind } from "./action-scan";

/**
 * The "Only … can …" line a viewer reads in place of a hidden control
 * (`WhoCan`) is read from the act's gate in ACTION_GATES, never typed by hand, so a gate change
 * changes the words. Pure, so client parts can use it; `who-can-words.test.ts` holds every
 * `WhoCan` in the tree to a real action.
 */

/**
 * Acts whose stricter gate guards one branch only, with the branch. The line names who can take
 * the act itself; the branch says its own refusal when it is reached.
 */
const BRANCH_ONLY: Record<string, { gates: GateKind[]; why: string }> = {
  // Intake's review had one (adding someone new to route to); that is `addRoutePerson` now (WO-ask, slice D).
};

// `keeper` (D-554) is every signed-in person, so no one is told who can.
const WHO: Record<Exclude<GateKind, "reader" | "keeper">, string> = {
  acting: "writers and super admins",
  writer: "writers and super admins",
  superAdmin: "a super admin",
  // The operator is any super admin while OPERATOR_EMAILS is unset, as it is live. A server
  // page that knows the list names the people with `operatorWhoCan()` instead.
  operator: "a super admin",
};
const STRICTEST: Array<keyof typeof WHO> = ["operator", "superAdmin", "writer", "acting"];

/** Who may take the act, as the words after "Only": "writers and super admins", "a super admin". */
export function whoCan(action: string): string {
  const gates = ACTION_GATES[action];
  if (!gates) throw new Error(`No gate on record for ${action}`);
  const branch = BRANCH_ONLY[action]?.gates ?? [];
  const kind = STRICTEST.find((k) => gates.includes(k) && !branch.includes(k));
  if (!kind) throw new Error(`${action} is open to every reader or every signed-in person, so no one is told who can`);
  return WHO[kind];
}

/** "Only writers and super admins can record outcomes." */
export const whoCanLine = (action: string, act: string): string => `Only ${whoCan(action)} can ${act}.`;
