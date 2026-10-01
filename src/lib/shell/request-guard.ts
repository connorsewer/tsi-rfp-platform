/**
 * Request limits the proxy applies before any page or server action runs (D-052). The app has
 * no per-field limits of its own, and every server action accepts a 50 MB body, so without this
 * one oversized paste, a flood of posts or endless password guesses reach the database and the
 * checks. Real data sits far below every number here: the longest library answer is about 51,000
 * characters, the longest title about 2,200.
 *
 * The counters live in memory, so they reset when the site restarts. That is fine for one
 * Railway instance; several instances would need a shared store. Shared counters (S6) are moot
 * while the site runs as one instance on one SQLite volume: a second instance couldn't share the
 * database either, so the counters move to a shared store when the database does (D-125).
 */

export const REQUEST_LIMITS = {
  /** A post that carries no files (every server action called with plain arguments). */
  bodyBytes: 512 * 1024,
  /** Everything posted to an open review link (/r/…), which needs no password. */
  reviewBodyBytes: 256 * 1024,
  /** A post with files. Matches `UPLOAD_LIMIT_MB` and `serverActions.bodySizeLimit`. */
  uploadBytes: 50 * 1024 * 1024,
  /** One typed field inside a form post. */
  fieldChars: 250_000,
  /** Files in one post. */
  files: 200,
} as const;

export const RATE_LIMITS = {
  /** Wrong passwords from one address before it has to wait. */
  failedSignIns: { max: 20, windowMs: 15 * 60_000 },
  /** Posts from one address. A person clicking fast makes a few a second at most. */
  posts: { max: 300, windowMs: 60_000 },
  /** Posts to review links from one address. A reviewer records one verdict per link. */
  reviewPosts: { max: 30, windowMs: 10 * 60_000 },
  /**
   * Calls to /api/mcp with one live agent key, counted by the key's id (D-125). An agent working
   * through a queue makes a few calls a second at most, so 120 a minute (two a second, sustained)
   * never slows real work, while a leaked or looping key can't hammer the database and the checks.
   * The key's daily cap covers only model spend, not reads and writes.
   */
  agentCalls: { max: 120, windowMs: 60_000 },
} as const;

/**
 * Fixed-window counter per key. Old windows are dropped as they are passed, and the map is
 * cleared outright if it ever grows past `maxKeys`, so a spray of fake addresses can't grow it.
 */
export class WindowCounter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** Counts one hit. False once the key is over its limit for this window. */
  hit(key: string, now = Date.now()): boolean {
    const entry = this.current(key, now) ?? { count: 0, resetAt: now + this.windowMs };
    entry.count += 1;
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) this.hits.clear();
    this.hits.set(key, entry);
    return entry.count <= this.max;
  }

  /** Whether the key is over its limit, without counting. */
  blocked(key: string, now = Date.now()): boolean {
    return (this.current(key, now)?.count ?? 0) >= this.max;
  }

  /** Seconds until the key's window ends. */
  retryAfter(key: string, now = Date.now()): number {
    const entry = this.current(key, now);
    return entry ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  private current(key: string, now: number) {
    const entry = this.hits.get(key);
    if (entry && entry.resetAt <= now) {
      this.hits.delete(key);
      return undefined;
    }
    return entry;
  }
}

/**
 * The caller's address. Railway's edge sets X-Real-IP to the client address and overwrites
 * whatever the client sent; on the laptop there is no proxy, so everything is "local".
 */
export function clientAddress(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || "local";
}

export type Refusal = { status: 403 | 413 | 429; message: string; retryAfter?: number };

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Size check from the headers alone. Null when the request may go on to the body check. */
export function sizeRefusal(method: string, pathname: string, headers: Headers, isReview: boolean): Refusal | null {
  if (!WRITE_METHODS.has(method)) return null;
  const length = Number(headers.get("content-length") ?? "");
  if (!Number.isFinite(length) || length <= 0) return null;
  const multipart = (headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
  const cap = isReview ? REQUEST_LIMITS.reviewBodyBytes : multipart ? REQUEST_LIMITS.uploadBytes : REQUEST_LIMITS.bodyBytes;
  if (length <= cap) return null;
  return { status: 413, message: tooLarge(isReview || !multipart ? "That is more text than one form takes." : `Files in one upload can total ${mb(REQUEST_LIMITS.uploadBytes)} MB.`) };
}

/** Field and file checks on a form post, after the size check passed. */
/**
 * D-157. A write from another site's page. A browser sends the site password (and a lax cookie on
 * a top-level form post) with it, so a page elsewhere could post to a route here. Server actions
 * check this themselves; route handlers (Word downloads, Library snippets) get it here. Browsers
 * always name the origin of a cross-site write; a request without one is not from a browser page.
 * The agent endpoint takes a key in a header no other site can set, so it is left alone.
 */
export function crossSiteRefusal(method: string, headers: Headers, agentPath: boolean): Refusal | null {
  if (!WRITE_METHODS.has(method) || agentPath) return null;
  const origin = headers.get("origin");
  if (!origin) return null;
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  let from: string;
  try {
    from = new URL(origin).host.toLowerCase();
  } catch {
    from = "";
  }
  return from && from === host ? null : { status: 403, message: "Not saved. That came from another site." };
}

export function formRefusal(form: FormData): Refusal | null {
  let files = 0;
  for (const value of form.values()) {
    if (typeof value === "string") {
      if (value.length > REQUEST_LIMITS.fieldChars) {
        return { status: 413, message: tooLarge(`One field can hold ${REQUEST_LIMITS.fieldChars.toLocaleString("en-US")} characters.`) };
      }
    } else if (++files > REQUEST_LIMITS.files) {
      return { status: 413, message: tooLarge(`One upload can carry ${REQUEST_LIMITS.files} files.`) };
    }
  }
  return null;
}

const tooLarge = (what: string) => `Not saved. ${what} Split it up, or ask for the limit to be raised.`;
const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));

export const counters = {
  failedSignIns: new WindowCounter(RATE_LIMITS.failedSignIns.max, RATE_LIMITS.failedSignIns.windowMs),
  posts: new WindowCounter(RATE_LIMITS.posts.max, RATE_LIMITS.posts.windowMs),
  reviewPosts: new WindowCounter(RATE_LIMITS.reviewPosts.max, RATE_LIMITS.reviewPosts.windowMs),
  agentCalls: new WindowCounter(RATE_LIMITS.agentCalls.max, RATE_LIMITS.agentCalls.windowMs),
};

/** Counts one call with an accepted agent key. A refusal once the key is past its rate for the window. */
export function agentCallRefusal(keyId: string, now = Date.now()): Refusal | null {
  if (counters.agentCalls.hit(keyId, now)) return null;
  return { status: 429, message: "Too many calls with this key. Wait a minute, then try again.", retryAfter: counters.agentCalls.retryAfter(keyId, now) };
}

/** Post counts per address, open review links counted on their own tighter limit as well. */
export function rateRefusal(method: string, address: string, isReview: boolean, now = Date.now()): Refusal | null {
  if (!WRITE_METHODS.has(method)) return null;
  if (isReview && !counters.reviewPosts.hit(address, now)) {
    return { status: 429, message: "Too many tries from this connection. Wait a few minutes, then try again.", retryAfter: counters.reviewPosts.retryAfter(address, now) };
  }
  if (!counters.posts.hit(address, now)) {
    return { status: 429, message: "Too many changes at once from this connection. Wait a minute, then try again.", retryAfter: counters.posts.retryAfter(address, now) };
  }
  return null;
}
