/**
 * X-5. The one phrasing for answers still to write, on every page that counts them ("82 not drafted"),
 * so Answers, Document, Proposal, To approve and Export never read as three different counts.
 * It matches the stage bar's "drafted".
 */
export const notDrafted = (n: number) => `${n.toLocaleString()} not drafted`;

/** The same count's zero. */
export const EVERY_DRAFTED = "Every answer has a draft";
