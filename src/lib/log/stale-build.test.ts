import { describe, expect, it } from "vitest";
import { FAST_MS, RESEND_WAITS_MS, canResend, gapAnswer, isMissingAction, isServerAction, isStaleBuild, joinable, readBuild, sameAct, timed } from "./stale-build";

describe("isStaleBuild", () => {
  it("knows a page left open across a deploy", () => {
    expect(isStaleBuild({ name: "UnrecognizedActionError", message: 'Server Action "7fc6" was not found on the server.' })).toBe(true);
    expect(isStaleBuild({ name: "Error", message: 'Server Action "7fc6279063" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action' })).toBe(true);
    expect(isStaleBuild({ name: "ChunkLoadError", message: "Loading chunk 123 failed." })).toBe(true);
    expect(isStaleBuild({ name: "Error", message: "Loading CSS chunk app/layout failed" })).toBe(true);
    // A server action answered by a deploy mid-swap (Requirements page, 2026-10-16).
    expect(isStaleBuild({ name: "Error", message: "An unexpected response was received from the server." })).toBe(true);
  });
  it("leaves every other error alone", () => {
    expect(isStaleBuild({ name: "TypeError", message: "Cannot read properties of undefined" })).toBe(false);
    expect(isStaleBuild(null)).toBe(false);
  });
});

describe("isMissingAction", () => {
  it("knows the answer to a server action the build doesn't have", () => {
    expect(isMissingAction(new Response(null, { status: 404, headers: { "x-nextjs-action-not-found": "1" } }))).toBe(true);
    expect(isMissingAction(new Response(null, { status: 404 }))).toBe(false);
    expect(isMissingAction(new Response("ok"))).toBe(false);
  });
});

describe("readBuild", () => {
  it("takes only a build id", () => {
    expect(readBuild({ build: "Xk3_9-aZ" })).toBe("Xk3_9-aZ");
    expect(readBuild({ build: "<html>" })).toBeNull();
    expect(readBuild({ build: "" })).toBeNull();
    expect(readBuild({})).toBeNull();
    expect(readBuild(null)).toBeNull();
    expect(readBuild("<!doctype html>")).toBeNull();
  });
});

describe("gapAnswer (D-387)", () => {
  const proxy = (status: number) => new Response("Application failed to respond", { status, headers: { "content-type": "application/json" } });
  it("sends again a fast 502 or 503 from the proxy: no copy took it", () => {
    expect(gapAnswer(proxy(502), 40)).toBe("resend");
    expect(gapAnswer(new Response("<html>", { status: 503, headers: { "content-type": "text/html" } }), FAST_MS)).toBe("resend");
    expect(gapAnswer(new Response(null, { status: 502 }), 0)).toBe("resend");
  });
  it("holds a slow 502 or 503, which may have reached a copy that ran the act", () => {
    expect(gapAnswer(proxy(502), FAST_MS + 1)).toBe("unreached");
    expect(gapAnswer(proxy(503), 25_000)).toBe("unreached");
  });
  it("never sends a 504 again, fast or slow", () => {
    expect(gapAnswer(proxy(504), 10)).toBe("unreached");
    expect(gapAnswer(proxy(504), 60_000)).toBe("unreached");
  });
  it("passes on the app's own answers", () => {
    expect(gapAnswer(new Response("0:[]", { status: 200, headers: { "content-type": "text/x-component" } }), 10)).toBe("answer");
    expect(gapAnswer(new Response("0:[]", { status: 502, headers: { "content-type": "text/x-component; charset=utf-8" } }), 10)).toBe("answer");
    expect(gapAnswer(new Response("error", { status: 500 }), 10)).toBe("answer");
    expect(gapAnswer(new Response(null, { status: 404, headers: { "x-nextjs-action-not-found": "1" } }), 10)).toBe("answer");
  });
  it("waits 60 seconds in all", () => {
    expect(RESEND_WAITS_MS.reduce((a, b) => a + b, 0)).toBe(60_000);
  });
});

describe("canResend (D-387)", () => {
  const form = new FormData();
  form.set("1_reason", "Is the 2024 figure still current?");
  it("sends again an address with the bodies Next sends", () => {
    expect(canResend("/rfps/1", { method: "POST", body: "[\"x\"]" })).toBe(true);
    expect(canResend(new URL("https://x.test/rfps/1"), { method: "POST", body: form })).toBe(true);
    expect(canResend("/rfps/1", { method: "POST", body: new URLSearchParams("a=1") })).toBe(true);
  });
  it("leaves everything else as it was", () => {
    expect(canResend(new Request("https://x.test/rfps/1", { method: "POST", body: "[]" }))).toBe(false);
    expect(canResend("/rfps/1", { method: "POST" })).toBe(false);
    expect(canResend("/rfps/1", { method: "POST", body: new Blob(["x"]) })).toBe(false);
    expect(canResend("/rfps/1", { method: "POST", body: new ReadableStream() })).toBe(false);
    const stop = new AbortController();
    stop.abort();
    expect(canResend("/rfps/1", { method: "POST", body: "[]", signal: stop.signal })).toBe(false);
  });
});

describe("isServerAction (D-387)", () => {
  it("knows a server action by its header", () => {
    expect(isServerAction("/rfps/1", { method: "POST", headers: { "Next-Action": "7fc6" } })).toBe(true);
    expect(isServerAction(new Request("https://x.test/rfps/1", { method: "POST", headers: { "next-action": "7fc6" } }))).toBe(true);
  });
  it("leaves pages, links, routes and uploads alone", () => {
    expect(isServerAction("/rfps/1")).toBe(false);
    expect(isServerAction("/rfps/1", { headers: { "Next-Action": "7fc6" } })).toBe(false);
    expect(isServerAction("/api/ask", { method: "POST", body: "{}" })).toBe(false);
  });
});

describe("timed (D-387)", () => {
  const clock = (...times: number[]) => () => times.shift()!;
  it("a send that rejects fast answers as the gap: sent again", async () => {
    const { response, ms } = await timed(() => Promise.reject(new TypeError("Failed to fetch")), clock(0, 500));
    expect(gapAnswer(response, ms)).toBe("resend");
  });
  it("a send that rejects slowly may have run: held", async () => {
    const { response, ms } = await timed(() => Promise.reject(new TypeError("Failed to fetch")), clock(0, FAST_MS + 500));
    expect(gapAnswer(response, ms)).toBe("unreached");
  });
  it("an abort is thrown on, not held", async () => {
    await expect(timed(() => Promise.reject(new DOMException("stopped", "AbortError")), clock(0, 10))).rejects.toThrow("stopped");
  });
  it("an answer passes through with its time", async () => {
    const { response, ms } = await timed(async () => new Response("ok"), clock(10, 30));
    expect(ms).toBe(20);
    expect(await response.text()).toBe("ok");
  });
});

describe("sameAct (D-387)", () => {
  const act = (body: BodyInit, id = "7fc6") => sameAct({ method: "POST", headers: { "next-action": id }, body });
  it("is the same for the same action and body", () => {
    expect(act('["a"]')).toBe(act('["a"]'));
    expect(act(new URLSearchParams("a=1"))).toBe(act(new URLSearchParams("a=1")));
    const a = new FormData();
    a.set("reason", "x");
    const b = new FormData();
    b.set("reason", "x");
    expect(act(a)).toBe(act(b));
  });
  it("differs for another action, another body, or another file", () => {
    expect(act('["a"]')).not.toBe(act('["a"]', "other"));
    expect(act('["a"]')).not.toBe(act('["b"]'));
    const file = new File(["one"], "a.docx");
    const a = new FormData();
    a.set("file", file);
    const same = new FormData();
    same.set("file", file);
    const twin = new FormData();
    twin.set("file", new File(["one"], "a.docx"));
    expect(act(a)).toBe(act(same));
    expect(act(a)).not.toBe(act(twin));
  });
});

describe("joinable (D-387)", () => {
  it("gives each caller its own answer to read", async () => {
    const acts = joinable();
    let land!: (r: Response) => void;
    const first = acts.start("k", new Promise<Response>((done) => (land = done)));
    const second = acts.join("k")!;
    expect(second).toBeDefined();
    land(new Response("saved"));
    expect(await (await first).text()).toBe("saved");
    expect(await (await second).text()).toBe("saved");
  });
  it("sends a press after the first one settles as new", async () => {
    const acts = joinable();
    await acts.start("k", Promise.resolve(new Response("saved")));
    await Promise.resolve();
    expect(acts.join("k")).toBeUndefined();
    expect(acts.join("other")).toBeUndefined();
  });
});
