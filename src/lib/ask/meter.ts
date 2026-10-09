/**
 * WO-ask step 1 item 8 (the turn meter). After each step the turn's stream carries what the turn
 * has spent so far and where it pauses, as a transient data part: the panel draws it in the work
 * line and under the header while the turn runs, and nothing saves it. The saved turn's cost is
 * read back from `ai_runs`. Pure, so the panel can share the name without the turn's server code.
 */
export const METER_PART = "data-meter";

export interface Meter {
  /** What the turn has spent so far, in dollars. */
  spent_usd: number;
  /** Where the turn pauses (`ask.turn_pause_usd`). */
  pause_usd: number;
}
