import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { EVIDENCE_SHAPE, fitsShape } from "@/lib/evidence/shape";
import { GET } from "./route";

getDb().insert(S.facts_registry).values({ fact_id: "f1", label: "Headcount", value_text: "10,000+", source: "registry", governance: "verified" }).run();
const get = (ev: string) => GET(new NextRequest(`http://app.local/api/evidence?ev=${encodeURIComponent(ev)}`));

describe("GET /api/evidence", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
  });

  it("stamps a fact with the shape the panel reads, never to be kept by the browser", async () => {
    const r = await get("fact:f1");
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const body = await r.json();
    expect(fitsShape(body)).toBe(true);
    expect(body.delete).toEqual({ refused: null, stated: null, answers: [] });
    // Fields the route adds count toward the shape too (shape.ts): if this list changes, raise EVIDENCE_SHAPE.
    expect(EVIDENCE_SHAPE).toBe(7);
    expect(Object.keys(body).sort()).toEqual(["can_edit", "certification", "check_after", "companies", "delete", "fact", "kind", "last_change", "never_set", "no_source", "people", "proof", "section", "sets", "shape", "source_label", "standard", "steward", "superseded_by", "supersedes"]);
  });

  it("stamps the answer for a link it does not understand too", async () => {
    const r = await get("nonsense");
    expect(r.status).toBe(400);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(fitsShape(await r.json())).toBe(true);
  });
});
