import { log } from "@/lib/log/logger";
import { isStaleBuild } from "@/lib/log/stale-build";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 8_000;
/** A page stuck in an error loop can post as fast as it renders: past this many a minute, the rest are dropped. */
const PER_MINUTE = 60;
let minute = { start: 0, seen: 0 };
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

/**
 * A page's error boundary reports here, behind the same sign-in as the page, so the error
 * reaches the server log and (when ERROR_TRACKER_DSN is set) the tracker without the DSN ever
 * going to the browser. Takes a few named fields and nothing else; the logger redacts them.
 */
export async function POST(request: Request) {
  const now = Date.now();
  if (now - minute.start > 60_000) minute = { start: now, seen: 0 };
  if (++minute.seen > PER_MINUTE) return new Response(null, { status: 204 });
  const raw = await request.text().catch(() => "");
  if (raw.length > MAX_BYTES) return new Response(null, { status: 413 });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return new Response(null, { status: 400 });
  }
  const err = { name: text(body.name, 100) ?? "Error", message: text(body.message, 1_000) ?? "", stack: text(body.stack, 4_000) };
  // D-428: a tab open across a deploy that calls code the new build no longer has is expected after every
  // deploy, not a fault of the new copy: its own scope, which the check after each deploy shows but does not fail on.
  log.error(isStaleBuild(err) ? "client_stale" : "client", "error boundary", { ref: text(body.ref, 40) ?? null, path: text(body.path, 300)?.split("?")[0] ?? null, err });
  return new Response(null, { status: 204 });
}
