import { generateObject } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { resolveModel } from "./providers";
import { finished, streamingFetch, streamingOn } from "./stream-fetch";

const sse = (...events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const RESPONSE = { id: "resp_1", object: "response", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "{}" }] }], usage: { input_tokens: 3, output_tokens: 1 } };

describe("the streamed OpenAI transport (eval recordings in the cloud)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("asks for a Responses call streamed and hands back the finished response, nothing else changed", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const base = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(sse({ type: "response.created", response: { id: "resp_1" } }, { type: "response.output_text.delta", delta: "{}" }, { type: "response.completed", response: RESPONSE }), { headers: { "content-type": "text/event-stream", "x-request-id": "r1" } });
    }) as unknown as typeof fetch;
    const res = await streamingFetch(base)("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify({ model: "m", input: "hi", temperature: 0 }) });
    expect(seen).toEqual([{ url: "https://api.openai.com/v1/responses", body: { model: "m", input: "hi", temperature: 0, stream: true } }]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("x-request-id")).toBe("r1");
    expect(await res.json()).toEqual(RESPONSE);
  });

  it("passes everything else through untouched: other paths, GETs, a call already streamed, an error status", async () => {
    const base = vi.fn(async () => new Response("plain", { status: 200 })) as unknown as typeof fetch;
    const f = streamingFetch(base);
    expect(await (await f("https://api.openai.com/v1/embeddings", { method: "POST", body: "{}" })).text()).toBe("plain");
    expect(await (await f("https://api.openai.com/v1/responses/abc", { method: "GET" })).text()).toBe("plain");
    expect(await (await f("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify({ stream: true }) })).text()).toBe("plain");
    const denied = streamingFetch((async () => new Response('{"error":{"message":"no"}}', { status: 401 })) as unknown as typeof fetch);
    expect((await denied("https://api.openai.com/v1/responses", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("turns a failed, errored or cut-off stream into an error the SDK reads as one", async () => {
    const h = new Headers();
    expect(finished(sse({ type: "response.failed", response: { error: { code: "server_error", message: "boom" } } }), h).status).toBe(500);
    expect(await finished(sse({ type: "error", code: "rate_limit", message: "slow down" }), h).json()).toEqual({ error: { type: "error", code: "rate_limit", message: "slow down" } });
    expect(finished(sse({ type: "response.created", response: {} }), h).status).toBe(502);
    expect((await finished(sse({ type: "response.incomplete", response: { ...RESPONSE, status: "incomplete" } }), h).json()).status).toBe("incomplete");
  });

  it("is off unless OPENAI_STREAM=on, and then only OpenAI models use it", () => {
    vi.stubEnv("OPENAI_STREAM", "");
    expect(streamingOn()).toBe(false);
    vi.stubEnv("OPENAI_STREAM", "on");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    expect(streamingOn()).toBe(true);
    expect(resolveModel("openai", "gpt-test")).toBeTruthy();
  });

  it("gives the AI SDK the same object a plain call would", async () => {
    vi.stubEnv("OPENAI_STREAM", "on");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const response = { ...RESPONSE, model: "gpt-test", created_at: 1, output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: '{"answer":"yes"}', annotations: [] }] }] };
      return new Response(sse({ type: "response.created", response: { id: "resp_1" } }, { type: "response.completed", response }), { headers: { "content-type": "text/event-stream" } });
    });
    const { object } = await generateObject({ model: resolveModel("openai", "gpt-test"), schema: z.object({ answer: z.string() }), prompt: "Yes?" });
    expect(object).toEqual({ answer: "yes" });
    expect(bodies[0].stream).toBe(true);
  });
});
