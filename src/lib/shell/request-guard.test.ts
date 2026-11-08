import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { RATE_LIMITS, REQUEST_LIMITS, WindowCounter, agentCallRefusal, signInMissed, signInPassed, signInRetryAfter, signInWait, clientAddress, counters, crossSiteRefusal, formRefusal, keepCountersIn, rateRefusal, sizeRefusal } from "./request-guard";
import { cleanLine } from "./clean-text";
import { xmlSafe } from "@/lib/export/word";

const h = (o: Record<string, string>) => new Headers(o);

describe("crossSiteRefusal (D-157)", () => {
  const site = "tsi-rfp.example.app";
  it("lets reads, same-site writes and unsigned writes with no origin through", () => {
    expect(crossSiteRefusal("GET", h({ host: site, origin: "https://evil.example" }), { exempt: false })).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: site, origin: `https://${site}` }), { exempt: false })).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: "internal:8080", "x-forwarded-host": site, origin: `https://${site}` }), { exempt: false })).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: site }), { exempt: false })).toBeNull();
  });

  it("refuses a write from another site's page", () => {
    expect(crossSiteRefusal("POST", h({ host: site, origin: "https://evil.example" }), { exempt: false })?.status).toBe(403);
    expect(crossSiteRefusal("DELETE", h({ host: site, origin: `https://${site}.evil.example` }), { exempt: false })?.status).toBe(403);
    expect(crossSiteRefusal("POST", h({ host: site, origin: "null" }), { exempt: false })?.status).toBe(403);
  });

  it("leaves the agent endpoint to its key", () => {
    expect(crossSiteRefusal("POST", h({ host: site, origin: "https://claude.ai" }), { exempt: true })).toBeNull();
  });

  it("refuses a signed-in write that names no origin, unless its path is exempt", () => {
    expect(crossSiteRefusal("POST", h({ host: site }), { exempt: false, signedIn: true })?.status).toBe(403);
    expect(crossSiteRefusal("POST", h({ host: site, origin: `https://${site}` }), { exempt: false, signedIn: true })).toBeNull();
    expect(crossSiteRefusal("GET", h({ host: site }), { exempt: false, signedIn: true })).toBeNull();
    expect(crossSiteRefusal("POST", h({ host: site }), { exempt: true, signedIn: true })).toBeNull();
  });
});

describe("crossSiteRefusal's two switches", () => {
  const site = "tsi-rfp.example.app";
  const origins = { none: {}, same: { origin: `https://${site}` }, other: { origin: "https://evil.example" } } as const;
  // Each case: exempt, signed in, and the status for a write with no origin, from this site, and from another site.
  const CASES: [exempt: boolean, signedIn: boolean, none: number | null, same: number | null, other: number | null][] = [
    [false, false, null, null, 403],
    [false, true, 403, null, 403],
    [true, false, null, null, null],
    [true, true, null, null, null],
  ];
  it.each(CASES)("exempt %s, signed in %s", (exempt, signedIn, none, same, other) => {
    const status = (o: Record<string, string>) => crossSiteRefusal("POST", h({ host: site, ...o }), { exempt, signedIn })?.status ?? null;
    expect([status(origins.none), status(origins.same), status(origins.other)]).toEqual([none, same, other]);
    expect(crossSiteRefusal("GET", h({ host: site, ...origins.other }), { exempt, signedIn })).toBeNull();
  });
});

describe("sizeRefusal", () => {
  it("lets reads and small posts through", () => {
    expect(sizeRefusal("GET", "/today", h({ "content-length": "999999999" }), { review: false })).toBeNull();
    expect(sizeRefusal("POST", "/today", h({ "content-length": "2000", "content-type": "text/plain" }), { review: false })).toBeNull();
  });

  it("refuses a post without files past half a megabyte", () => {
    const r = sizeRefusal("POST", "/content/1", h({ "content-length": String(REQUEST_LIMITS.bodyBytes + 1), "content-type": "text/plain;charset=UTF-8" }), { review: false });
    expect(r?.status).toBe(413);
  });

  it("lets an upload run to 50 MB and no further", () => {
    const multipart = { "content-type": "multipart/form-data; boundary=x" };
    expect(sizeRefusal("POST", "/intake", h({ ...multipart, "content-length": String(40 * 1024 * 1024) }), { review: false })).toBeNull();
    expect(sizeRefusal("POST", "/intake", h({ ...multipart, "content-length": String(REQUEST_LIMITS.uploadBytes + 1) }), { review: false })?.status).toBe(413);
  });

  it("holds open review links to a quarter megabyte of text, and one expert's file to 16 MB (D-337)", () => {
    const multipart = { "content-type": "multipart/form-data; boundary=x" };
    expect(sizeRefusal("POST", "/r/abc", h({ "content-length": String(REQUEST_LIMITS.reviewBodyBytes + 1) }), { review: true })?.status).toBe(413);
    expect(sizeRefusal("POST", "/r/abc/upload", h({ ...multipart, "content-length": String(15 * 1024 * 1024) }), { review: true })).toBeNull();
    expect(sizeRefusal("POST", "/r/abc/upload", h({ ...multipart, "content-length": String(REQUEST_LIMITS.reviewUploadBytes + 1) }), { review: true })?.status).toBe(413);
    expect(sizeRefusal("POST", "/r/abc", h({ ...multipart, "content-length": String(REQUEST_LIMITS.reviewBodyBytes + 1) }), { review: true })?.status).toBe(413);
    expect(sizeRefusal("POST", "/r/abc/upload", h({ "content-length": String(REQUEST_LIMITS.reviewBodyBytes + 1) }), { review: true })?.status).toBe(413);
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
});

describe("counters in the database", () => {
  afterEach(() => keepCountersIn(null));

  it("keeps a window across a restart: a new connection to the same file sees it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "counters-")), "rfp.sqlite");
    keepCountersIn(openDb(file).$client);
    const before = new WindowCounter(2, 60_000, undefined, "test_scope");
    expect([before.hit("10.0.0.1", 0), before.hit("10.0.0.1", 1), before.hit("10.0.0.1", 2)]).toEqual([true, true, false]);

    keepCountersIn(openDb(file).$client);
    const after = new WindowCounter(2, 60_000, undefined, "test_scope");
    expect(after.blocked("10.0.0.1", 10)).toBe(true);
    expect(after.retryAfter("10.0.0.1", 10)).toBe(60);
    expect(after.blocked("10.0.0.2", 10)).toBe(false);
    // The window passes, and the next hit opens a new one.
    expect(after.blocked("10.0.0.1", 60_000)).toBe(false);
    expect(after.hit("10.0.0.1", 60_000)).toBe(true);
    after.reset("10.0.0.1");
    expect(after.count("10.0.0.1", 60_001).count).toBe(1);
  });

  it("counts in memory when the database refuses", () => {
    const db = openDb(":memory:");
    keepCountersIn(db.$client);
    db.$client.exec("DROP TABLE request_counters");
    const c = new WindowCounter(1, 1000, undefined, "test_scope");
    expect(c.hit("a", 0)).toBe(true);
    expect(c.blocked("a", 1)).toBe(true);
  });

  it("drops passed windows as hits arrive", () => {
    const db = openDb(":memory:");
    keepCountersIn(db.$client);
    const c = new WindowCounter(5, 1000, undefined, "test_scope");
    for (let i = 0; i < 300; i++) c.hit(`10.0.${i}`, i < 200 ? 0 : 5000);
    const rows = db.$client.prepare("SELECT count(*) AS n FROM request_counters WHERE scope = 'test_scope'").get() as { n: number };
    expect(rows.n).toBeLessThanOrEqual(100);
  });
});

describe("rateRefusal", () => {
  it("counts script policy reports on their own limit, never on the posts changes use", () => {
    const address = "203.0.113.77";
    const now = 1_000_000;
    counters.posts.reset(address);
    counters.cspReports.reset(address);
    for (let i = 0; i < RATE_LIMITS.cspReports.max; i++) expect(rateRefusal("POST", address, { review: false, cspReport: true, now })).toBeNull();
    expect(rateRefusal("POST", address, { review: false, cspReport: true, now })).toMatchObject({ status: 429 });
    // The first change after them is the address's first post of the window.
    expect(rateRefusal("POST", address, { review: false, now })).toBeNull();
    expect(counters.posts.count(address, now).count).toBe(2);
    counters.posts.reset(address);
    counters.cspReports.reset(address);
  });
});

describe("rateRefusal's two switches", () => {
  // Each case: a review link, a script report, and which limits one write counts on.
  const CASES: [review: boolean, cspReport: boolean, posts: number, reviewPosts: number, cspReports: number][] = [
    [false, false, 1, 0, 0],
    [true, false, 1, 1, 0],
    [false, true, 0, 0, 1],
    [true, true, 0, 0, 1],
  ];
  it.each(CASES)("review %s, script report %s", (review, cspReport, posts, reviewPosts, cspReports) => {
    const address = "203.0.113.78";
    const now = 2_000_000;
    for (const c of [counters.posts, counters.reviewPosts, counters.cspReports]) c.reset(address);
    expect(rateRefusal("POST", address, { review, cspReport, now })).toBeNull();
    // `count` is itself a hit, so each reads one past what the write counted.
    const counted = [counters.posts, counters.reviewPosts, counters.cspReports].map((c) => c.count(address, now).count - 1);
    expect(counted).toEqual([posts, reviewPosts, cspReports]);
    for (const c of [counters.posts, counters.reviewPosts, counters.cspReports]) c.reset(address);
  });

  it("refuses a review link's writes on its own tighter limit first", () => {
    const address = "203.0.113.79";
    const now = 3_000_000;
    for (const c of [counters.posts, counters.reviewPosts]) c.reset(address);
    for (let i = 0; i < RATE_LIMITS.reviewPosts.max; i++) expect(rateRefusal("POST", address, { review: true, now })).toBeNull();
    expect(rateRefusal("POST", address, { review: true, now })).toMatchObject({ status: 429, message: expect.stringMatching(/^Too many tries/) });
    expect(rateRefusal("POST", address, { review: false, now })).toBeNull();
    for (const c of [counters.posts, counters.reviewPosts]) c.reset(address);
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

describe("wrong passwords (D-388)", () => {
  const office = "203.0.113.7";
  const personKey = (who: string) => `${office}|person:${createHash("sha256").update(who).digest("hex")}`;
  afterEach(() => {
    for (const who of ["neil@tsico.com", "joanna@tsico.com"]) counters.failedSignIns.reset(personKey(who));
    counters.failedSignInsAddress.reset(office);
  });

  it("make one person wait at an address while others there still sign in", () => {
    const t = 2_000_000;
    for (let i = 0; i < RATE_LIMITS.failedSignIns.max; i++) signInMissed(office, { person: "Neil@TSIco.com" }, t);
    expect(signInWait(office, { person: "neil@tsico.com" }, t)).toBe("Too many wrong passwords. Try again in 15 minutes.");
    expect(signInWait(office, { person: "neil@tsico.com" }, t + 13 * 60_000 + 1)).toBe("Too many wrong passwords. Try again in 2 minutes.");
    expect(signInWait(office, { person: "neil@tsico.com" }, t + 14 * 60_000 + 30_000)).toBe("Too many wrong passwords. Try again in 1 minute.");
    expect(signInRetryAfter(office, { person: "neil@tsico.com" }, t)).toBe(RATE_LIMITS.failedSignIns.windowMs / 1000);
    expect(signInWait(office, { person: "joanna@tsico.com" }, t)).toBeNull();
    expect(signInRetryAfter(office, { person: "joanna@tsico.com" }, t)).toBe(0);
  });

  it("make the whole address wait once wrong passwords for anyone pass the address count", () => {
    const t = 3_000_000;
    for (let i = 0; i < RATE_LIMITS.failedSignInsAddress.max; i++) signInMissed(office, { person: `guess${i}@example.com` }, t);
    expect(signInWait(office, { person: "joanna@tsico.com" }, t)).toBe("Too many wrong passwords came from this address. Try again in 15 minutes.");
    for (let i = 0; i < RATE_LIMITS.failedSignInsAddress.max; i++) counters.failedSignIns.reset(personKey(`guess${i}@example.com`));
  });

  it("keep a person's count apart from a shared password's, whatever the person typed as their email", () => {
    const t = 5_000_000;
    for (let i = 0; i < RATE_LIMITS.failedSignIns.max; i++) signInMissed(office, { person: "admin" }, t);
    expect(signInWait(office, { shared: "admin" }, t)).toBeNull();
    counters.failedSignIns.reset(personKey("admin"));
  });

  it("clear a person's count when their password is right", () => {
    const t = 4_000_000;
    for (let i = 0; i < RATE_LIMITS.failedSignIns.max; i++) signInMissed(office, { person: "neil@tsico.com" }, t);
    signInPassed(office, { person: "neil@tsico.com" });
    expect(signInWait(office, { person: "neil@tsico.com" }, t)).toBeNull();
  });

  it("never stores what was typed in the email box", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-"));
    const db = openDb(join(dir, "c.sqlite"));
    keepCountersIn(db.$client);
    const typed = "Hunter2-typed-as-email";
    try {
      signInMissed(office, { person: typed }, 6_000_000);
      const rows = db.$client.prepare("SELECT scope, key FROM request_counters").all() as { scope: string; key: string }[];
      expect(rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(rows).toLowerCase()).not.toContain(typed.toLowerCase());
    } finally {
      counters.failedSignIns.reset(personKey(typed.toLowerCase()));
      counters.failedSignInsAddress.reset(office);
      keepCountersIn(null);
    }
  });
});
