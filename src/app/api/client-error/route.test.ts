import { afterEach, describe, expect, it, vi } from "vitest";
import { errorCount, resetErrorCount } from "@/lib/log/error-count";
import { siteHealthErrors } from "@/lib/agent/site-health-op";
import { judge, type SiteHealth } from "@/lib/shell/after-deploy";
import { POST } from "./route";

const post = (body: string) => POST(new Request("http://x/api/client-error", { method: "POST", body }));

describe("/api/client-error", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs a page's error with named fields only, redacted, path without its query", async () => {
    const out = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post(JSON.stringify({ name: "TypeError", message: "mail jane@x.gov", stack: "TypeError\n at a (b.js:1:2)", path: "/rfps/1?ask=secret", extra: "dropped" }));
    expect(res.status).toBe(204);
    const line = String(out.mock.calls[0][0]);
    expect(line).toContain("/rfps/1");
    for (const leak of ["jane@x.gov", "ask=secret", "dropped"]) expect(line).not.toContain(leak);
  });

  it("counts a tab still on the old build as seen, not failing, so it never fails the check after a deploy (D-428)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetErrorCount();
    await post(JSON.stringify({ name: "ChunkLoadError", message: "Loading chunk 4521 failed.", path: "/rfps/1/drafting" }));
    await post(JSON.stringify({ name: "Error", message: 'Server Action "00ab" was not found on the server.', path: "/today" }));
    expect(errorCount().by_scope).toEqual({ client_stale: 2 });
    const read: SiteHealth = {
      commit: "1c87c75",
      build: "b",
      started_at: "2026-11-07T20:02:00Z",
      key_lanes: ["read"],
      health: { disk: null, background: { stalled: [] }, missing_programs: [] },
      errors: siteHealthErrors(),
    };
    const v = judge(read, read, 200);
    expect(v.passed).toBe(true);
    expect(v.seen).toHaveLength(1);
    // Any other page error still fails it.
    await post(JSON.stringify({ name: "TypeError", message: "x is undefined", path: "/today" }));
    expect(judge(read, { ...read, errors: siteHealthErrors() }, 200).passed).toBe(false);
  });

  it("refuses what isn't a small JSON body", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ message: "x".repeat(9_000) }))).status).toBe(413);
  });

  it("drops what a stuck page sends past sixty a minute, then takes them again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2099-01-01T10:00:00Z"));
      const out = vi.spyOn(console, "error").mockImplementation(() => {});
      const body = JSON.stringify({ message: "loop" });
      for (let i = 0; i < 80; i++) expect((await post(body)).status).toBe(204);
      expect(out.mock.calls.length).toBe(60);
      vi.setSystemTime(new Date("2099-01-01T10:01:01Z"));
      await post(body);
      expect(out.mock.calls.length).toBe(61);
    } finally {
      vi.useRealTimers();
    }
  });
});
