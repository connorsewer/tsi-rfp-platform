import { performance } from "node:perf_hooks";

/** Long enough that a page being made shows as busy, short enough that a pass still moves along between presses. */
const WATCH_MS = 50;
/** A thread busier than this over the watch is working for somebody. */
const BUSY = 0.3;
/** On a server that never rests, one piece still gets its turn this often. */
const LONGEST_WAIT_MS = 5_000;

/**
 * Runs a piece of background work once the server's one thread has been mostly idle for a moment. `setImmediate` is not
 * enough: a page is made in many pieces, and after each one an immediate gets its turn, so a long pass doubled or
 * tripled the time of every page made while it ran. Waiting on a model or the network counts as idle.
 */
export function whenQuiet(work: () => void, longest = LONGEST_WAIT_MS): void {
  const start = performance.now();
  const watch = () => {
    const from = performance.eventLoopUtilization();
    setTimeout(() => {
      const busy = performance.eventLoopUtilization(from).utilization > BUSY;
      if (busy && performance.now() - start < longest) watch();
      else work();
    }, WATCH_MS);
  };
  watch();
}
