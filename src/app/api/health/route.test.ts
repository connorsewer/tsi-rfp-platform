import { describe, expect, it, vi } from "vitest";

// D-386: the deploy healthcheck fails while a program the app starts is missing, so Railway keeps the running copy.
const missing = vi.fn((): string[] => []);
vi.mock("@/lib/domain/db", () => ({ getDb: () => ({ get: () => 1 }) }));
vi.mock("@/lib/shell/outside-programs", () => ({ missingPrograms: () => missing() }));

const { GET } = await import("./route");

describe("/api/health", () => {
  it("answers ok when the database opens and every program is there", async () => {
    const r = await GET(new Request("http://x/api/health"));
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("ok");
  });

  it("answers 503 naming a missing program", async () => {
    missing.mockReturnValueOnce(["unzip"]);
    const r = await GET(new Request("http://x/api/health"));
    expect(r.status).toBe(503);
    expect(await r.text()).toBe("missing programs: unzip");
  });
});
