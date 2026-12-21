/** D-335's one line for a page whose code a deploy replaced: the update notice and the evidence panel say it. */
export const UPDATED_RELOAD = "Signet was updated. Reload the page to continue.";

/**
 * A page left open across a deploy calls code the new build no longer has: a server action whose
 * id changed, or a script chunk that is gone. Trying again can't fix it; only a reload can. Seen
 * live on 2026-10-15 (a Drafting page, "Server Action … was not found on the server"), and on
 * 2026-10-16 (a Requirements page whose server action got the swapping deploy's non-RSC reply).
 */
export function isStaleBuild(error: { name?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const name = error.name ?? "";
  const message = error.message ?? "";
  return (
    name === "UnrecognizedActionError" ||
    name === "ChunkLoadError" ||
    /Server Action "[^"]*" was not found on the server/.test(message) ||
    /Failed to find Server Action/.test(message) ||
    /An unexpected response was received from the server/.test(message) ||
    /Loading (CSS )?chunk [\w./-]+ failed/.test(message)
  );
}

/**
 * The server's answer when a server action's id isn't in its build: the page's code is from the
 * build before. Next throws on it, which would take the page down to its error boundary; the
 * page holds the act instead (`src/components/shell/update-notice.tsx`, D-335).
 */
export function isMissingAction(response: Pick<Response, "headers">): boolean {
  return response.headers.get("x-nextjs-action-not-found") === "1";
}

/** A build id from `/api/build`, or null for anything else (a sign-in page, an error, a proxy's page). */
export function readBuild(body: unknown): string | null {
  const build = (body as { build?: unknown } | null)?.build;
  return typeof build === "string" && /^[\w-]{1,64}$/.test(build) ? build : null;
}

/**
 * D-387. While a deploy or a restart swaps the copies (the volume means the old one stops before the new
 * one starts, D-107), Railway's proxy answers every request 502 for about 10 to 15 seconds. The app never
 * answers a server action 502, 503 or 504 itself, and a real action reply is an RSC stream
 * (`text/x-component`), so such an answer came from the proxy.
 *
 * Only a fast 502 or 503 is sent again: the proxy found no copy to take it, so nothing ran. A slow one may
 * have reached a copy that ran the act before it stopped, and a 504 is the proxy giving up on a copy that
 * had it; either is held as not reached rather than sent twice. `answer` is anything else, passed on as it came.
 */
export type GapAnswer = "resend" | "unreached" | "answer";

/** An answer that came back within this long of the send found no copy at all. */
export const FAST_MS = 3_000;

export function gapAnswer(response: Pick<Response, "status" | "headers">, elapsedMs: number): GapAnswer {
  const { status } = response;
  if (status !== 502 && status !== 503 && status !== 504) return "answer";
  if ((response.headers.get("content-type") ?? "").includes("text/x-component")) return "answer";
  return status !== 504 && elapsedMs <= FAST_MS ? "resend" : "unreached";
}

/** Waits before each resend of an act the gap answered: 60 s in all, room for a gap that runs long. */
export const RESEND_WAITS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

/**
 * Sends and times it, for `gapAnswer`. A send that rejects (a connection dropped mid-swap) answers as the
 * proxy's 502 at the time it failed: sent again only when it failed fast, held as not reached when slow.
 * An abort is thrown on, so an aborted act is not held.
 */
export async function timed(send: () => Promise<Response>, now: () => number = () => performance.now()): Promise<{ response: Response; ms: number }> {
  const sent = now();
  const response = await send().catch((error: unknown) => {
    // An act the page aborted ends there, as it would without D-387.
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return new Response(null, { status: 502 });
  });
  return { response, ms: now() - sent };
}

const ids = new WeakMap<object, number>();
let lastId = 0;
/** A file or blob in a body is the same only when it is the same object; it is never read to compare. */
function idOf(o: object): number {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = ++lastId));
  return id;
}

/**
 * What makes two presses the same act: the action id, and the body (a string or search params as text, a
 * form entry by entry, a file in it by identity). Only bodies `canResend` takes.
 */
export function sameAct(init: RequestInit): string {
  const id = new Headers(init.headers).get("next-action");
  const body = init.body;
  if (typeof body === "string") return `${id}\ns:${body}`;
  if (body instanceof URLSearchParams) return `${id}\nq:${body.toString()}`;
  const entries = [...(body as FormData).entries()].map(([k, v]) => [k, typeof v === "string" ? v : { file: idOf(v) }]);
  return `${id}\nf:${JSON.stringify(entries)}`;
}

/**
 * Acts being sent again, by `sameAct`. A press of the same act while one runs joins it. Each caller gets its
 * own clone of the one answer, so each can read it; the answer itself is never read. Once it settles the entry
 * goes, so a later press is sent as new.
 */
export function joinable() {
  const running = new Map<string, Promise<Response>>();
  return {
    join(key: string): Promise<Response> | undefined {
      return running.get(key)?.then((r) => r.clone());
    },
    start(key: string, answer: Promise<Response>): Promise<Response> {
      running.set(key, answer);
      const done = () => void (running.get(key) === answer && running.delete(key));
      answer.then(done, done);
      return answer.then((r) => r.clone());
    },
  };
}

/** A server action's request: Next sends its id in the `Next-Action` header. */
export function isServerAction(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "POST") return false;
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  return headers.has("next-action");
}

/**
 * Only a request that can be sent again exactly as it was: an address with a string, form or search-params
 * body (how Next sends an action), not aborted. Anything else meets the gap as it did before D-387.
 */
export function canResend(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (input instanceof Request) return false;
  if (init?.signal?.aborted) return false;
  const body = init?.body;
  return typeof body === "string" || body instanceof FormData || body instanceof URLSearchParams;
}
