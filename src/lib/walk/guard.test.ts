import { describe, expect, it } from "vitest";
import { walkRefusal } from "./guard";

// D-428: the weekly walk spends nothing and touches nothing live.

const where = { baseURL: "http://127.0.0.1:3300", db: "/tmp/signet-walk-x/e2e.sqlite", dir: "/tmp/signet-walk-x" };

describe("weekly walk guard (D-428)", () => {
  it("starts with no provider key, its own server and a database in its temp folder", () => {
    expect(walkRefusal({ OPENAI_API_KEY: "" }, where)).toBeNull();
  });
  it("refuses a provider key, another host or a database outside the temp folder", () => {
    expect(walkRefusal({ OPENAI_API_KEY: "sk-x" }, where)).toMatch(/OPENAI_API_KEY/);
    expect(walkRefusal({}, { ...where, baseURL: "https://tsi-rfp-platform-production.up.railway.app" })).toMatch(/127\.0\.0\.1/);
    expect(walkRefusal({}, { ...where, db: "/app/data/rfp.sqlite" })).toMatch(/temp folder/);
  });
});
