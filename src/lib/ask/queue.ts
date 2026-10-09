/**
 * WO-ask step 1 item 8, the queued message. One message typed while a turn runs is sent as its own
 * turn only after that turn ended done. A pause at the meter, a stop, "Interrupted by an update",
 * "Needs you", the allowance or a failure puts it back in the composer, unsent. The panel and the
 * eval runner (S1-18, S2-16) both decide with this.
 */
export const queuedRunsAfter = (status: string | null | undefined): boolean => status === "done";
