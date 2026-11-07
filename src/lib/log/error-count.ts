/**
 * D-428. This copy of the server's own count of the errors it logged since it started, for the check
 * after each deploy (`site_health`, `scripts/after-deploy.ts`). Memory only: a restart starts at 0, which
 * is the point, since the check asks about the copy that just started. Scope and ref only, never a
 * message or a field, which can hold words people typed.
 *
 * Kept on globalThis: the server can load this module more than once (bug run W2), and every copy must add
 * to the one count.
 */
export interface ErrorCount {
  since: string;
  total: number;
  by_scope: Record<string, number>;
  /** The last few, newest first. */
  last: { at: string; scope: string; ref: string | null }[];
}

/**
 * Scopes whose errors are not the new copy's fault: the CRM, the buyer portals, the mail service, the AI
 * provider's embeddings, the backup target, and a tab still open on the old build (`client_stale`). The
 * check shows them as "Seen, not failing"; an error in any other scope fails the deploy. "ai" is not here
 * on purpose: its one error ("prompt not kept") is Signet's own.
 */
export const OUTSIDE_SCOPES: ReadonlySet<string> = new Set(["crm", "portals", "email", "embeddings", "backup", "client_stale"]);

export const failsDeploy = (scope: string) => !OUTSIDE_SCOPES.has(scope);

/**
 * A ref is kept only when it is one the app makes itself: the digest Next.js gives an error (digits) or an
 * id the logger makes ("err_" and a random part). Anything else, such as a review-link token, a path or a
 * message, is stored as null.
 */
export const OWN_REF = /^(\d{1,20}|err_[a-z0-9]{6,16})$/;

const KEEP = 10;
export const ERRORS_KEY = Symbol.for("signet.errors");
type Store = { since: string; total: number; by_scope: Map<string, number>; last: ErrorCount["last"] };
const fresh = (now = new Date()): Store => ({ since: now.toISOString(), total: 0, by_scope: new Map(), last: [] });
const slot = () => globalThis as unknown as Record<symbol, Store | undefined>;
const store = (): Store => (slot()[ERRORS_KEY] ??= fresh());

export function countError(scope: string, ref: unknown, now = new Date()): void {
  const s = store();
  s.total++;
  s.by_scope.set(scope, (s.by_scope.get(scope) ?? 0) + 1);
  s.last.unshift({ at: now.toISOString(), scope, ref: typeof ref === "string" && OWN_REF.test(ref) ? ref : null });
  s.last.length = Math.min(s.last.length, KEEP);
}

export function errorCount(): ErrorCount {
  const s = store();
  return { since: s.since, total: s.total, by_scope: Object.fromEntries(s.by_scope), last: [...s.last] };
}

/** Tests only. */
export function resetErrorCount(now = new Date()): void {
  slot()[ERRORS_KEY] = fresh(now);
}
