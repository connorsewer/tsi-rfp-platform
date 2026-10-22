import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { line, log, redact, scrub } from "./logger";

const NOW = new Date("2026-10-09T12:00:00.000Z");

describe("redact", () => {
  it("never lets a key, a secret, a cookie or an email address through", () => {
    const text = [
      "key rfx_live_9f8e7d6c5b4a3210 used",
      "hook whsec_abcdefghijklmnop signed",
      "provider sk-proj-ABCDEFGHIJKLMNOP refused",
      "Cookie: rfx_session=s3ss10nvalue; rfx_admin=adm1nvalue",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      "AKIAABCDEFGHIJKLMNOP",
      "from jane.doe@buyer.example.gov",
      "GET /r/Rv1ewT0kenAbc123/file/abc failed",
      "at /welcome/Inv1teT0kenXyz789",
    ].join("\n");
    const out = redact(text);
    for (const leak of ["9f8e7d6c5b4a3210", "abcdefghijklmnop", "ABCDEFGHIJKLMNOP", "s3ss10nvalue", "adm1nvalue", "eyJhbGci", "AKIAABCD", "jane.doe", "buyer.example", "Rv1ewT0kenAbc123", "Inv1teT0kenXyz789"]) expect(out).not.toContain(leak);
    expect(out).toContain("/r/[redacted]/file/abc");
    expect(out).toContain("/welcome/[redacted]");
    expect(out).toContain("rfx_[redacted]");
    expect(out).toContain("[email]");
  });

  it("leaves ordinary words, actor ids and short prefixes alone", () => {
    expect(redact("nikki.parker resumed 3 jobs; rfx_ and sk- alone")).toBe("nikki.parker resumed 3 jobs; rfx_ and sk- alone");
  });
});

describe("scrub", () => {
  it("drops secret-named fields whatever they hold, and flattens errors", () => {
    const err = Object.assign(new Error("call to jane@x.com failed"), { digest: "123456" });
    const out = scrub({ password: "hunter2", apiKey: "x", headers: { cookie: "a" }, job: "j1", passed: true, err }) as Record<string, unknown>;
    expect(out).toMatchObject({ password: "[redacted]", apiKey: "[redacted]", headers: { cookie: "[redacted]" }, job: "j1", passed: true });
    expect(out.err).toMatchObject({ name: "Error", message: "call to [email] failed", digest: "123456" });
  });

  it("stops at deep or circular nesting instead of throwing", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => scrub(a)).not.toThrow();
  });
});

describe("line", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("writes one JSON object per line on the live site", () => {
    vi.stubEnv("NODE_ENV", "production");
    const out = line("error", "queue", "settle failed", { job_id: "j1", err: new Error("boom") }, NOW);
    expect(out).not.toContain("\n");
    expect(JSON.parse(out)).toMatchObject({ t: NOW.toISOString(), level: "error", scope: "queue", msg: "settle failed", job_id: "j1", err: { message: "boom" } });
  });

  it("renames a field that would take one of the line's own keys, so Railway still shows it", () => {
    vi.stubEnv("NODE_ENV", "production");
    const out = JSON.parse(line("error", "crm", "sync failed", { message: "INVALID_DATA Status", level: "x" }, NOW));
    expect(out).toMatchObject({ level: "error", msg: "sync failed", detail_message: "INVALID_DATA Status", detail_level: "x" });
    expect(out).not.toHaveProperty("message");
  });

  it("stays a readable line on a laptop", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(line("info", "email", "reminders sent", { sent: 2 }, NOW)).toBe('[email] reminders sent {"sent":2}');
  });

  it("never throws out of a caller", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("stdout closed");
    });
    expect(() => log.error("x", "y")).not.toThrow();
    spy.mockRestore();
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("one way to log", () => {
  it("leaves no bare console call in the app outside the logger", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      // The selfcheck scripts print to a person at a terminal on purpose; they never run in the app.
      .filter((file) => !file.endsWith(join("log", "logger.ts")) && !file.includes("selfcheck"))
      .filter((file) => /\bconsole\.(log|info|warn|error|debug)\(/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(src.length + 1));
    expect(offenders).toEqual([]);
  });
});
