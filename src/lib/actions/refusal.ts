import type { Refusal, RefusalCode } from "@/lib/shell/me";

/**
 * Why an action refused (WO-ask step 0a). The request gates' codes come from `shell/me`
 * (`signed_out`, `read_only`, `super_admin`, `operator`); these are the ones `runAction` and Ask add:
 * - `not_allowed`: the principal's role, or a job whose person can't act any more;
 * - `rfp_closed`: the RFP is closed and the action isn't one of the few that work on a closed one;
 * - `invalid_input`: the input doesn't parse, or the act itself can't take it; the message names the field or says why;
 * - `moved_on`, `over_allowance`, `on_the_line`, `stale_card`: for cards, spend and the line (step 0b on);
 * - `blocked_claim`: the words would add a claim TSI may not make (D-086); the message names it.
 */
export const ACTION_REFUSAL_CODES = ["not_allowed", "rfp_closed", "invalid_input", "moved_on", "over_allowance", "on_the_line", "stale_card", "blocked_claim"] as const;
export type ActionRefusalCode = (typeof ACTION_REFUSAL_CODES)[number];

/** The one refusal shape: today's `Refusal`, with the wider set of codes. Nothing a caller reads is removed. */
export interface ActionRefusal extends Omit<Refusal, "code"> {
  code: RefusalCode | ActionRefusalCode;
}

export const refuse = (code: ActionRefusalCode, message: string): ActionRefusal => ({ ok: false, code, error: message, message });

/** The request gates' codes, every one of `shell/me`'s `RefusalCode`: the check below fails to compile if one is left out. */
const GATE_CODES = ["signed_out", "read_only", "super_admin", "operator"] as const satisfies readonly RefusalCode[];
const everyGateCode: [Exclude<RefusalCode, (typeof GATE_CODES)[number]>] extends [never] ? true : false = true;
void everyGateCode;

/** Whether a result is a refusal in the one shape, as opposed to an action's own `{ ok: false }`. */
export function isActionRefusal(r: unknown): r is ActionRefusal {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    x.ok === false &&
    typeof x.code === "string" &&
    ((ACTION_REFUSAL_CODES as readonly string[]).includes(x.code) || (GATE_CODES as readonly string[]).includes(x.code)) &&
    typeof x.message === "string" &&
    x.message.length > 0 &&
    x.error === x.message &&
    (x.admin === undefined || x.admin === true)
  );
}
