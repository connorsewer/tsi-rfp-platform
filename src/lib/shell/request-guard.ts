/**
 * Request limits the proxy applies before any page or server action runs (D-052). Every server
 * action accepts a 50 MB body and nothing else bounds a field, so without these an oversized
 * paste, a flood of posts or endless password guesses reach the database and the checks. Real
 * data sits far below every number here: the longest library answer is about 51,000 characters,
 * the longest title about 2,200.
 *
 * The counters live in the database's `request_counters` table once it is open, so a restart
 * doesn't hand a password guesser or a flood a fresh window, and the proxy and the server actions
 * count into the same rows. One instance on one SQLite volume shares the table; a second
 * instance would share it only with the database (D-125).
 */

import { createHash } from "node:crypto";
import { errorText, log } from "@/lib/log/logger";
import type Database from "better-sqlite3";
import { UPLOAD_LIMIT_BYTES } from "@/lib/ingest/upload-limits";
import { EXPERT_FILE_MAX_BYTES, EXPERT_FILE_MAX_MB } from "@/lib/review/expert-file-limits";

export const REQUEST_LIMITS = {
  /** A post that carries no files (every server action called with plain arguments). */
  bodyBytes: 512 * 1024,
  /** Everything posted to an open review link (/r/…), which needs no password. */
  reviewBodyBytes: 256 * 1024,
  /** D-337: one expert's file posted to a review link's upload route, with 1 MB of room for the form around it. */
  reviewUploadBytes: EXPERT_FILE_MAX_BYTES + 1024 * 1024,
  /** A post with files: `UPLOAD_LIMIT_BYTES`, which `next.config.ts` also sets as `serverActions.bodySizeLimit`. */
  uploadBytes: UPLOAD_LIMIT_BYTES,
  /** One typed field inside a form post. */
  fieldChars: 250_000,
  files: 200,
} as const;

export const RATE_LIMITS = {
  /**
   * Wrong passwords for one person (or one shared password) from one address before that person has to
   * wait there (D-388). A whole office shares one address, so one person's mistakes never lock out the rest.
   */
  failedSignIns: { max: 20, windowMs: 15 * 60_000 },
  /** Wrong passwords for anyone from one address: guessing across many people from one place still waits. */
  failedSignInsAddress: { max: 100, windowMs: 15 * 60_000 },
  /** Wrong or retired agent keys from one address, counted apart from people's passwords. */
  failedAgentKeys: { max: 20, windowMs: 15 * 60_000 },
  /** Posts from one address. A person clicking fast makes a few a second at most. */
  posts: { max: 300, windowMs: 60_000 },
  /** Posts to review links from one address. A reviewer records one verdict per link. */
  reviewPosts: { max: 30, windowMs: 10 * 60_000 },
  /**
   * Browser reports of what the page script policy blocked, from one address. A page that
   * trips a rule reports once per load, so 60 a minute covers a busy office; they never count
   * against the posts real changes use, so a noisy page or a stranger's junk can't crowd them out.
   */
  cspReports: { max: 60, windowMs: 60_000 },
  /**
   * Calls to /api/mcp with one live agent key, counted by the key's id (D-125). An agent working
   * through a queue makes a few calls a second at most, so 120 a minute (two a second, sustained)
   * never slows real work, while a leaked or looping key can't hammer the database and the checks.
   * The key's daily cap covers only model spend, not reads and writes.
   */
  agentCalls: { max: 120, windowMs: 60_000 },
} as const;

export interface Window {
  count: number;
  resetAt: number;
}

/**
 * Where a counter keeps its windows: the database's `request_counters` table, shared by the proxy
 * and the server actions, or the counter's own memory in this process.
 */
export interface CounterStore {
  hit(scope: string, key: string, windowMs: number, now: number): Window;
  /** The key's open window, if it has one. */
  peek(scope: string, key: string, windowMs: number, now: number): Window | undefined;
  reset(scope: string, key: string): void;
  prune(scope: string, windowMs: number, now: number): void;
}

let store: CounterStore | null = null;
let storeFailed = false;

/** Counters with a scope count into the database from here on. `getDb` calls this when it opens it. */
export function keepCountersIn(sqlite: Database.Database | null): void {
  store = sqlite ? sqliteStore(sqlite) : null;
}

/** The `request_counters` table. Each hit is one upsert that opens a new window once the last has passed. */
export function sqliteStore(sqlite: Database.Database): CounterStore {
  const hit = sqlite.prepare<{ scope: string; key: string; ms: number; now: number }, { count: number; window_start: number }>(
    `INSERT INTO request_counters (scope, key, window_start, count) VALUES (@scope, @key, @now, 1)
     ON CONFLICT (scope, key) DO UPDATE SET
       count = CASE WHEN window_start + @ms <= @now THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start + @ms <= @now THEN @now ELSE window_start END
     RETURNING count, window_start`,
  );
  const peek = sqlite.prepare<[string, string], { count: number; window_start: number }>("SELECT count, window_start FROM request_counters WHERE scope = ? AND key = ?");
  const reset = sqlite.prepare("DELETE FROM request_counters WHERE scope = ? AND key = ?");
  const prune = sqlite.prepare("DELETE FROM request_counters WHERE scope = ? AND window_start <= ?");
  return {
    hit(scope, key, ms, now) {
      const row = hit.get({ scope, key, ms, now })!;
      return { count: row.count, resetAt: row.window_start + ms };
    },
    peek(scope, key, ms, now) {
      const row = peek.get(scope, key);
      return row && row.window_start + ms > now ? { count: row.count, resetAt: row.window_start + ms } : undefined;
    },
    reset(scope, key) {
      reset.run(scope, key);
    },
    prune(scope, ms, now) {
      prune.run(scope, now - ms);
    },
  };
}

/**
 * One counter's windows in a map, keyed without the scope. Old windows are dropped as they are
 * passed, and the map is cleared outright if it ever grows past `maxKeys`, so it needs no sweep.
 */
export function memoryStore(hits: Map<string, Window>, maxKeys: number): CounterStore {
  const current = (key: string, now: number) => {
    const entry = hits.get(key);
    if (entry && entry.resetAt <= now) {
      hits.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    hit(_scope, key, windowMs, now) {
      const entry = current(key, now) ?? { count: 0, resetAt: now + windowMs };
      entry.count += 1;
      if (!hits.has(key) && hits.size >= maxKeys) hits.clear();
      hits.set(key, entry);
      return entry;
    },
    peek(_scope, key, _windowMs, now) {
      return current(key, now);
    },
    reset(_scope, key) {
      hits.delete(key);
    },
    prune() {},
  };
}

/** Hits between sweeps of a scope's passed windows, so a spray of made-up addresses can't grow the table. */
const PRUNE_EVERY = 256;

/**
 * Fixed-window counter per key. With a scope, it counts into the database once `keepCountersIn` has
 * run; without one, or until then, or if the database refuses a write, it counts in its own memory.
 */
export class WindowCounter {
  private memory: CounterStore;
  private sinceSweep = 0;
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    maxKeys = 10_000,
    private readonly scope?: string,
  ) {
    this.memory = memoryStore(new Map(), maxKeys);
  }

  /** Counts one hit. False once the key is over its limit for this window. */
  hit(key: string, now = Date.now()): boolean {
    return this.count(key, now).count <= this.max;
  }

  count(key: string, now = Date.now()): Window {
    return this.inStore((s, shared) => {
      if (shared && ++this.sinceSweep >= PRUNE_EVERY) {
        this.sinceSweep = 0;
        s.prune(this.scope ?? "", this.windowMs, now);
      }
      return s.hit(this.scope ?? "", key, this.windowMs, now);
    });
  }

  /** Whether the key is over its limit, without counting. */
  blocked(key: string, now = Date.now()): boolean {
    return (this.window(key, now)?.count ?? 0) >= this.max;
  }

  /** Seconds until the key's window ends. */
  retryAfter(key: string, now = Date.now()): number {
    const entry = this.window(key, now);
    return entry ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }

  /** Forgets the key in memory as well as in the database, so a window counted during a fallback goes too. */
  reset(key: string): void {
    this.memory.reset(this.scope ?? "", key);
    this.inStore((s) => s.reset(this.scope ?? "", key));
  }

  private window(key: string, now: number): Window | undefined {
    return this.inStore((s) => s.peek(this.scope ?? "", key, this.windowMs, now));
  }

  /**
   * Runs against the database store when this counter has a scope and the store is set, and against
   * this counter's memory otherwise or when the database throws.
   */
  private inStore<T>(run: (s: CounterStore, shared: boolean) => T): T {
    const shared = this.scope ? store : null;
    if (shared) {
      try {
        return run(shared, true);
      } catch (error) {
        // A busy or full disk must not stop requests; the memory window stands in until it recovers.
        if (!storeFailed) log.warn("request-guard", "request counters fell back to memory", { err: errorText(error) });
        storeFailed = true;
      }
    }
    return run(this.memory, false);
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

/**
 * D-337. The one route on a review link that takes a file. Its handler checks the link is live and
 * not moot before it reads the body, so the proxy leaves the body alone there.
 */
export const isReviewUpload = (pathname: string) => /^\/r\/[^/]+\/upload$/.test(pathname);

/** Size check from the headers alone. Null when the request may go on to the body check. */
export function sizeRefusal(method: string, pathname: string, headers: Headers, { review: isReview }: { review: boolean }): Refusal | null {
  if (!WRITE_METHODS.has(method)) return null;
  const length = Number(headers.get("content-length") ?? "");
  if (!Number.isFinite(length) || length <= 0) return null;
  const multipart = (headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
  const upload = isReview && multipart && isReviewUpload(pathname);
  const cap = upload ? REQUEST_LIMITS.reviewUploadBytes : isReview ? REQUEST_LIMITS.reviewBodyBytes : multipart ? REQUEST_LIMITS.uploadBytes : REQUEST_LIMITS.bodyBytes;
  if (length <= cap) return null;
  if (upload) return { status: 413, message: `This file is over ${EXPERT_FILE_MAX_MB} MB. Send a smaller file, or write your reply.` };
  return { status: 413, message: tooLarge(isReview || !multipart ? "That is more text than one form takes." : `Files in one upload can total ${mb(REQUEST_LIMITS.uploadBytes)} MB.`) };
}

/**
 * D-157. A write from another site's page. A browser sends the site password (and a lax cookie on
 * a top-level form post) with it, so a page elsewhere could post to a route here. Server actions
 * check this themselves; route handlers (Word downloads, Library snippets) get it here. Browsers
 * always name the origin of a write, cross-site or not, so a signed-in write that names
 * none didn't come from a page here and is refused too; a write with no session or password is
 * refused by the gate anyway. Exempt paths keep their own credential: the agent endpoint takes a
 * key in a header no other site can set, a review link its token, and CSP reports carry nothing.
 */
export function crossSiteRefusal(method: string, headers: Headers, { exempt, signedIn = false }: { exempt: boolean; signedIn?: boolean }): Refusal | null {
  if (!WRITE_METHODS.has(method) || exempt) return null;
  const origin = headers.get("origin");
  if (!origin) return signedIn ? { status: 403, message: "Not saved. That did not come from a page on this site." } : null;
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
  failedSignIns: new WindowCounter(RATE_LIMITS.failedSignIns.max, RATE_LIMITS.failedSignIns.windowMs, undefined, "failed_sign_ins"),
  failedSignInsAddress: new WindowCounter(RATE_LIMITS.failedSignInsAddress.max, RATE_LIMITS.failedSignInsAddress.windowMs, undefined, "failed_sign_ins_address"),
  failedAgentKeys: new WindowCounter(RATE_LIMITS.failedAgentKeys.max, RATE_LIMITS.failedAgentKeys.windowMs, undefined, "failed_agent_keys"),
  posts: new WindowCounter(RATE_LIMITS.posts.max, RATE_LIMITS.posts.windowMs, undefined, "posts"),
  reviewPosts: new WindowCounter(RATE_LIMITS.reviewPosts.max, RATE_LIMITS.reviewPosts.windowMs, undefined, "review_posts"),
  cspReports: new WindowCounter(RATE_LIMITS.cspReports.max, RATE_LIMITS.cspReports.windowMs, undefined, "csp_posts"),
  agentCalls: new WindowCounter(RATE_LIMITS.agentCalls.max, RATE_LIMITS.agentCalls.windowMs, undefined, "agent_calls"),
};

/** "Try again in 12 minutes", from the seconds left; never less than one minute. */
const tryAgainIn = (seconds: number) => {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
};

/** A shared password's name, so its count never meets a person's email typed as that word. */
export type SharedPassword = "site" | "admin";
/** Whose wrong passwords one count holds: a person (an email or a person id), or a shared password. */
export type PasswordOf = { person: string } | { shared: SharedPassword };
/** A person's part is a digest, so what was typed in the email box (a password, at times) is never stored. */
const signInKey = (address: string, who: PasswordOf) =>
  "shared" in who ? `${address}|shared:${who.shared}` : `${address}|person:${createHash("sha256").update(who.person.trim().toLowerCase()).digest("hex")}`;

/** The wait, or null, before a password for `who` is checked from this address. */
export function signInWait(address: string, who: PasswordOf, now = Date.now()): string | null {
  const key = signInKey(address, who);
  if (counters.failedSignInsAddress.blocked(address, now)) return `Too many wrong passwords came from this address. ${tryAgainIn(counters.failedSignInsAddress.retryAfter(address, now))}`;
  if (counters.failedSignIns.blocked(key, now)) return `Too many wrong passwords. ${tryAgainIn(counters.failedSignIns.retryAfter(key, now))}`;
  return null;
}

/** Seconds until a password for `who` may be tried again from this address. */
export function signInRetryAfter(address: string, who: PasswordOf, now = Date.now()): number {
  const key = signInKey(address, who);
  const person = counters.failedSignIns.blocked(key, now) ? counters.failedSignIns.retryAfter(key, now) : 0;
  const place = counters.failedSignInsAddress.blocked(address, now) ? counters.failedSignInsAddress.retryAfter(address, now) : 0;
  return Math.max(person, place);
}

/** One wrong password for `who`: it counts for them and for the address. */
export function signInMissed(address: string, who: PasswordOf, now = Date.now()): void {
  counters.failedSignIns.hit(signInKey(address, who), now);
  counters.failedSignInsAddress.hit(address, now);
}

/** A right password clears that person's count here; the address count runs out on its own. */
export function signInPassed(address: string, who: PasswordOf): void {
  counters.failedSignIns.reset(signInKey(address, who));
}

/** Counts one call with an accepted agent key. A refusal once the key is past its rate for the window. */
export function agentCallRefusal(keyId: string, now = Date.now()): Refusal | null {
  if (counters.agentCalls.hit(keyId, now)) return null;
  return { status: 429, message: "Too many calls with this key. Wait a minute, then try again.", retryAfter: counters.agentCalls.retryAfter(keyId, now) };
}

/**
 * Post counts per address, open review links counted on their own tighter limit as well. Script
 * policy reports count only on their own limit, never on the posts changes use.
 */
export function rateRefusal(method: string, address: string, { review: isReview, cspReport: isCspReport = false, now = Date.now() }: { review: boolean; cspReport?: boolean; now?: number }): Refusal | null {
  if (!WRITE_METHODS.has(method)) return null;
  if (isCspReport) {
    // A browser drops a refused report and tries again on a later page; no sentence reaches a person.
    return counters.cspReports.hit(address, now) ? null : { status: 429, message: "Too many reports.", retryAfter: counters.cspReports.retryAfter(address, now) };
  }
  if (isReview && !counters.reviewPosts.hit(address, now)) {
    return { status: 429, message: "Too many tries from this connection. Wait a few minutes, then try again.", retryAfter: counters.reviewPosts.retryAfter(address, now) };
  }
  if (!counters.posts.hit(address, now)) {
    return { status: 429, message: "Too many changes at once from this connection. Wait a minute, then try again.", retryAfter: counters.posts.retryAfter(address, now) };
  }
  return null;
}
