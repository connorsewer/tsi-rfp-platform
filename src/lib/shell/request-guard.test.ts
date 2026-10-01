import { describe, expect, it } from "vitest";
import { RATE_LIMITS, REQUEST_LIMITS, WindowCounter, agentCallRefusal, clientAddress, counters, crossSiteRefusal, formRefusal, sizeRefusal } from "./request-guard";
import { cleanLine } from "./clean-text";
import { xmlSafe } from "@/lib/export/word";

const h = (o: Record<string, string>) => new Headers(o);

describe("crossSiteRefusal (D-157)", () => {
  const site = "tsi-rfp.example.app";
  it("lets reads, same-site writes and writes with no origin through", () => {
    expect(crossSiteRefusal("GET", h({ host: site, origin: "https://evil.example" }), false)).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: site, origin: `https://${site}` }), false)).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: "internal:8080", "x-forwarded-host": site, origin: `https://${site}` }), false)).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: site }), false)).toBeNull();
  });

  it("refuses a write from another site's page", () => {
    expect(crossSiteRefusal("POST", h({ host: site, origin: "https://evil.example" }), false)?.status).toBe(403);
    expect(crossSiteRefusal("DELETE", h({ host: site, origin: `https://${site}.evil.example` }), false)?.status).toBe(403);
    expect(crossSiteRefusal("POST", h({ host: site, origin: "null" }), false)?.status).toBe(403);
  });

  it("leaves the agent endpoint to its key", () => {
    expect(crossSiteRefusal("POST", h({ host: site, origin: "https://claude.ai" }), true)).toBeNull();
  });
});

describe("sizeRefusal", () => {
  it("lets reads and small posts through", () => {
    expect(sizeRefusal("GET", "/today", h({ "content-length": "999999999" }), false)).toBeNull();
    expect(sizeRefusal("POST", "/today", h({ "content-length": "2000", "content-type": "text/plain" }), false)).toBeNull();
  });

  it("refuses a post without files past half a megabyte", () => {
    const r = sizeRefusal("POST", "/content/1", h({ "content-length": String(REQUEST_LIMITS.bodyBytes + 1), "content-type": "text/plain;charset=UTF-8" }), false);
    expect(r?.status).toBe(413);
  });

  it("lets an upload run to 50 MB and no further", () => {
    const multipart = { "content-type": "multipart/form-data; boundary=x" };
    expect(sizeRefusal("POST", "/intake", h({ ...multipart, "content-length": String(40 * 1024 * 1024) }), false)).toBeNull();
    expect(sizeRefusal("POST", "/intake", h({ ...multipart, "content-length": String(REQUEST_LIMITS.uploadBytes + 1) }), false)?.status).toBe(413);
  });

  it("holds open review links to a quarter megabyte, files or not", () => {
    const multipart = { "content-type": "multipart/form-data; boundary=x" };
    expect(sizeRefusal("POST", "/r/abc", h({ ...multipart, "content-length": String(REQUEST_LIMITS.reviewBodyBytes + 1) }), true)?.status).toBe(413);
  });
});

describe("formRefusal", () => {
  it("passes ordinary forms, emoji and all", () => {
    const f = new FormData();
    f.set("response_text", "We answer within 4 hours 😀 👩‍👩‍👧");
    f.append("files", new File(["x"], "a.pdf"));
    expect(formRefusal(f)).toBeNull();
  });

  it("refuses one field past the limit", () => {
    const f = new FormData();
    f.set("notes", "a".repeat(REQUEST_LIMITS.fieldChars + 1));
    expect(formRefusal(f)?.status).toBe(413);
  });

  it("refuses too many files", () => {
    const f = new FormData();
    for (let i = 0; i <= REQUEST_LIMITS.files; i++) f.append("files", new File(["x"], `${i}.txt`));
    expect(formRefusal(f)?.message).toContain(`${REQUEST_LIMITS.files} files`);
  });
});

describe("WindowCounter", () => {
  it("blocks past the limit and opens again when the window ends", () => {
    const c = new WindowCounter(3, 1000);
    expect([c.hit("a", 0), c.hit("a", 1), c.hit("a", 2)]).toEqual([true, true, true]);
    expect(c.blocked("a", 3)).toBe(true);
    expect(c.hit("a", 3)).toBe(false);
    expect(c.blocked("b", 3)).toBe(false);
    expect(c.retryAfter("a", 500)).toBe(1);
    expect(c.blocked("a", 1000)).toBe(false);
  });

  it("forgets a key on reset", () => {
    const c = new WindowCounter(1, 1000);
    c.hit("a", 0);
    expect(c.blocked("a", 0)).toBe(true);
    c.reset("a");
    expect(c.blocked("a", 0)).toBe(false);
  });

  it("can't be grown without bound by made-up addresses", () => {
    const c = new WindowCounter(5, 60_000, 100);
    for (let i = 0; i < 1000; i++) c.hit(`10.0.${i}`, 0);
    expect((c as unknown as { hits: Map<string, unknown> }).hits.size).toBeLessThanOrEqual(100);
  });
});

describe("clientAddress", () => {
  it("trusts Railway's X-Real-IP over anything the client sent", () => {
    expect(clientAddress(h({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
  });
  it("falls back to the last forwarded hop, then to local", () => {
    expect(clientAddress(h({ "x-forwarded-for": "1.2.3.4, 198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientAddress(h({}))).toBe("local");
  });
});

describe("cleanLine", () => {
  it("keeps emoji, accents and emoji sequences", () => {
    expect(cleanLine("Café 🚀 RFP 👩‍👩‍👧")).toBe("Café 🚀 RFP 👩‍👩‍👧");
  });
  it("drops invisible and direction-flipping characters", () => {
    expect(cleanLine("Nik​ki‮ Parker\u0000")).toBe("Nikki Parker");
  });
  it("turns line breaks and tabs into single spaces", () => {
    expect(cleanLine("  City of\n\tRegina  ")).toBe("City of Regina");
  });
  it("caps the length and survives non-strings", () => {
    expect([...cleanLine("😀".repeat(500))].length).toBe(300);
    expect(cleanLine(null)).toBe("");
  });
  it("puts composed and decomposed accents in one form", () => {
    expect(cleanLine("Café")).toBe("Café");
  });
});

describe("xmlSafe", () => {
  it("keeps the characters Word can hold and drops the ones it refuses", () => {
    expect(xmlSafe("a\u000bb\u0000c\u0007d 😀\tе")).toBe("a\nbcd 😀\tе");
  });
  it("replaces half an emoji instead of writing a broken file", () => {
    expect(xmlSafe("x\ud800y")).toBe("x�y");
  });
});

describe("site password with emoji and accents", () => {
  const basic = (pass: string) => "Basic " + Buffer.from(`any:${pass}`, "utf8").toString("base64");
  it("accepts an emoji password and matches accents however they were typed", async () => {
    const { checkSiteGate } = await import("./site-gate");
    expect(checkSiteGate("/today", basic("tsi🔒rfx"), "tsi🔒rfx")).toBe("allowed");
    expect(checkSiteGate("/today", basic("café"), "café")).toBe("allowed");
    expect(checkSiteGate("/today", basic("tsi🔓rfx"), "tsi🔒rfx")).toBe("challenge");
  });
});

describe("agentCallRefusal", () => {
  it("counts each key on its own and refuses past the rate until the window ends", () => {
    const t = 1_000_000;
    counters.agentCalls.reset("k1");
    counters.agentCalls.reset("k2");
    for (let i = 0; i < RATE_LIMITS.agentCalls.max; i++) expect(agentCallRefusal("k1", t)).toBeNull();
    expect(agentCallRefusal("k1", t + 1000)).toEqual({ status: 429, message: "Too many calls with this key. Wait a minute, then try again.", retryAfter: 59 });
    expect(agentCallRefusal("k2", t + 1000)).toBeNull();
    expect(agentCallRefusal("k1", t + RATE_LIMITS.agentCalls.windowMs)).toBeNull();
  });
});
