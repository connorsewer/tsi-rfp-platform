import { beforeEach, describe, expect, it, vi } from "vitest";
import { countError, errorCount, failsDeploy, resetErrorCount } from "./error-count";
import { log } from "./logger";

// D-428: the server's own count of its errors since it started, read by the check after each deploy.

describe("error count (D-428)", () => {
  beforeEach(() => resetErrorCount(new Date("2026-11-07T08:00:00Z")));

  it("is one count however many times the module is loaded", async () => {
    countError("queue", null);
    vi.resetModules();
    const again: typeof import("./error-count") = await import(/* @vite-ignore */ `./error-count.ts?again=${Date.now()}`);
    again.countError("export", null);
    expect(errorCount().total).toBe(2);
    expect(again.errorCount().total).toBe(2);
  });

  it("counts what log.error writes on the server, by scope, and never the words", () => {
    log.error("queue", "job failed for jane@buyer.gov", { ref: "err_ab12cd34", err: new Error("secret text") });
    log.warn("queue", "only a warning");
    const e = errorCount();
    expect(e).toMatchObject({ total: 1, by_scope: { queue: 1 } });
    expect(e.last[0]).toMatchObject({ scope: "queue", ref: "err_ab12cd34" });
    expect(JSON.stringify(e)).not.toMatch(/jane|secret/);
  });

  it("keeps a ref only when the app made it: a digest or an err_ id", () => {
    for (const ref of ["1234567890", "err_ab12cd34"]) countError("page", ref);
    for (const ref of ["rv_Tq9xZk3LmN0pQ7wE", "/r/abc", "a message with words", "x".repeat(65), 42]) countError("page", ref);
    expect(errorCount().last.map((l) => l.ref)).toEqual([null, null, null, null, null, "err_ab12cd34", "1234567890"]);
  });

  it("keeps the last 10, newest first", () => {
    for (let i = 0; i < 12; i++) countError("job", String(i));
    const e = errorCount();
    expect(e.total).toBe(12);
    expect(e.last).toHaveLength(10);
    expect(e.last[0].ref).toBe("11");
  });

  it("fails the deploy on Signet's own errors, and only shows errors that start outside it", () => {
    for (const s of ["queue", "request", "page", "client", "ai", "export"]) expect(failsDeploy(s), s).toBe(true);
    for (const s of ["crm", "portals", "email", "embeddings", "backup", "client_stale"]) expect(failsDeploy(s), s).toBe(false);
  });
});
