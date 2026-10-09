import { beforeEach, describe, expect, it, vi } from "vitest";

// ⌘K search is bundled into review-link pages, which the site password leaves open (D-046).
const auth = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(auth.value ? { authorization: auth.value } : {}) }));
vi.mock("@/lib/domain/db", () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }) }) }));
vi.mock("@/lib/today/acts", () => ({ openActs: () => [] }));
vi.mock("./palette", () => ({ searchPalette: () => ({ rfps: [{ id: "rfp:1", label: "SGI RFP 26-26" }], requirements: [], library: [] }) }));

import { searchPaletteAction } from "./palette-action";

const basic = (pass: string) => "Basic " + Buffer.from(`any:${pass}`).toString("base64");

describe("searchPaletteAction", () => {
  beforeEach(() => {
    vi.stubEnv("SITE_PASSWORD", "s3cret");
    auth.value = null;
  });

  it("returns nothing without the site password", async () => {
    expect(await searchPaletteAction("", null)).toEqual({ rfps: [], requirements: [], library: [] });
    auth.value = basic("wrong");
    expect((await searchPaletteAction("", null)).rfps).toHaveLength(0);
  });

  it("searches with the site password", async () => {
    auth.value = basic("s3cret");
    expect((await searchPaletteAction("", null)).rfps).toHaveLength(1);
  });

  it("searches on a laptop with no password set", async () => {
    vi.stubEnv("SITE_PASSWORD", "");
    expect((await searchPaletteAction("", null)).rfps).toHaveLength(1);
  });
});
