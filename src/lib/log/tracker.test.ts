import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_PER_MINUTE, eventFor, parseDsn, PER_MINUTE, report, resetTrackerWindow } from "./tracker";
import { log } from "./logger";

const DSN = "https://abc123@o1.ingest.example.io/4507";

describe("parseDsn (G-14b)", () => {
  it("turns a DSN into its envelope endpoint and key", () => {
    expect(parseDsn(DSN)).toEqual({ url: "https://o1.ingest.example.io/api/4507/envelope/", key: "abc123" });
    expect(parseDsn("https://k@glitchtip.example.com/sub/12")).toEqual({ url: "https://glitchtip.example.com/sub/api/12/envelope/", key: "k" });
  });

  it("is off for anything that isn't one", () => {
    for (const bad of [undefined, "", "not a url", "https://host/12", "https://k@host/notanumber", "ftp://k@host/1", "http://k@tracker.example.com/1"]) expect(parseDsn(bad)).toBeNull();
  });

  it("takes plain http only for a tracker on the same machine", () => {
    expect(parseDsn("http://k@localhost:8000/3")).toEqual({ url: "http://localhost:8000/api/3/envelope/", key: "k" });
  });
});

describe("eventFor", () => {
  it("carries the scope, the reference and the stack, and groups by where and what", () => {
    const e = eventFor("request", "unhandled error", { ref: "998877", path: "/today", err: { name: "TypeError", message: "x is undefined", stack: "TypeError: x\n    at load (/app/.next/server/today.js:10:5)" } }, { RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_GIT_COMMIT_SHA: "4cd11d7aaaaabbbbcccc" });
    expect(e).toMatchObject({ level: "error", logger: "request", environment: "production", release: "4cd11d7aaaaa", tags: { scope: "request", ref: "998877" }, extra: { ref: "998877", path: "/today" }, fingerprint: ["request", "unhandled error", "TypeError"] });
    expect(e.exception?.values[0]).toMatchObject({ type: "TypeError", value: "x is undefined", stacktrace: { frames: [{ function: "load", filename: "/app/.next/server/today.js", lineno: 10, colno: 5 }] } });
    expect(e.event_id).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("report", () => {
  afterEach(() => {
    resetTrackerWindow();
    vi.unstubAllEnvs();
  });

  it("does nothing without a DSN", async () => {
    const send = vi.fn();
    expect(await report("x", "y", {}, {}, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("posts one envelope with the key in the auth header", async () => {
    const send = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await report("queue", "settle failed", { job_id: "j1" }, { ERROR_TRACKER_DSN: DSN }, send as unknown as typeof fetch)).toBe(true);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://o1.ingest.example.io/api/4507/envelope/");
    expect((init.headers as Record<string, string>)["X-Sentry-Auth"]).toContain("sentry_key=abc123");
    const [head, item, event] = String(init.body).split("\n").map((l) => JSON.parse(l));
    expect(item).toEqual({ type: "event" });
    expect(event.event_id).toBe(head.event_id);
    expect(event.extra).toEqual({ job_id: "j1" });
  });

  it("never throws when the tracker is down, and caps a flood", async () => {
    const down = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await report("x", "y", {}, { ERROR_TRACKER_DSN: DSN }, down as unknown as typeof fetch)).toBe(false);
    resetTrackerWindow();
    const ok = vi.fn(async () => new Response(null, { status: 200 }));
    for (let i = 0; i < PER_MINUTE + 10; i++) await report("x", "y", {}, { ERROR_TRACKER_DSN: DSN }, ok as unknown as typeof fetch);
    expect(ok).toHaveBeenCalledTimes(PER_MINUTE);
  });

  it("gives pages' errors their own slice, so the server's still get through", async () => {
    const ok = vi.fn(async () => new Response(null, { status: 200 }));
    const env = { ERROR_TRACKER_DSN: DSN };
    for (let i = 0; i < PER_MINUTE; i++) await report("client", "loop", {}, env, ok as unknown as typeof fetch);
    expect(ok).toHaveBeenCalledTimes(CLIENT_PER_MINUTE);
    expect(await report("crm", "sync failed", {}, env, ok as unknown as typeof fetch)).toBe(true);
  });

  it("is fed by log.error with the logger's redaction already applied", async () => {
    vi.stubEnv("ERROR_TRACKER_DSN", DSN);
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    log.warn("x", "warnings stay in the log");
    log.error("crm", "sync failed for jane@buyer.gov", { token: "secret-value", err: new Error("key rfx_abcdefghijkl refused") });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const body = String((send.mock.calls[0][1] as RequestInit).body);
    for (const leak of ["jane@buyer.gov", "secret-value", "rfx_abcdefghijkl"]) expect(body).not.toContain(leak);
    vi.restoreAllMocks();
  });
});
