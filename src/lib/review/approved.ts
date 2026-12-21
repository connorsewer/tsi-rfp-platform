/**
 * D-480. The statuses that mean a person approved a written answer, said once. Pure, so client
 * components read it too. Nothing writes "final" today; it is kept so a later final approval still
 * counts. Whether a question is done (a filled slot counts too) is `questionStates` in ./question-done.
 */
export const APPROVED_STATUSES = ["approved", "final"] as const;

export type ApprovedStatus = (typeof APPROVED_STATUSES)[number];

/** Whether an answer's status means a person approved it. */
export const isApprovedStatus = (status: string | null | undefined): status is ApprovedStatus =>
  (APPROVED_STATUSES as readonly string[]).includes(status ?? "");

/** The same statuses for a raw SQL `in (...)`. */
export const APPROVED_SQL_LIST = `(${APPROVED_STATUSES.map((s) => `'${s}'`).join(", ")})`;

/** D-560: what an approval of words the checks had not read says, on its toast, its result and its Activity entry. */
export const CHECKS_NOT_READ = "The checks had not read this version.";
