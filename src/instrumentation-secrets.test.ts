import { afterEach, describe, expect, it, vi } from "vitest";
import { secretsKeyProblem } from "@/lib/shell/secrets";

const saved = { runtime: process.env.NEXT_RUNTIME, key: process.env.SECRETS_KEY };

afterEach(() => {
  process.env.NEXT_RUNTIME = saved.runtime;
  if (saved.key === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = saved.key;
  vi.restoreAllMocks();
});

describe("a short SECRETS_KEY refuses the start (G-32c)", () => {
  it("names the problem without the value", () => {
    expect(secretsKeyProblem({})).toBeNull();
    expect(secretsKeyProblem({ SECRETS_KEY: "k".repeat(44) })).toBeNull();
    const problem = secretsKeyProblem({ SECRETS_KEY: "hunter2" })!;
    expect(problem).toMatch(/shorter than 32 characters, so the server did not start/);
    expect(problem).not.toContain("hunter2");
  });

  it("register() logs it and throws before starting anything", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.SECRETS_KEY = "hunter2";
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { register } = await import("./instrumentation");
    await expect(register()).rejects.toThrow(/SECRETS_KEY is set but shorter/);
    expect(err.mock.calls.flat().join(" ")).toMatch(/SECRETS_KEY is set but shorter/);
    expect(err.mock.calls.flat().join(" ")).not.toContain("hunter2");
  });
});
