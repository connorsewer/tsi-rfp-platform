/**
 * Ops. A fetch for OpenAI's Responses API that asks for the answer streamed and hands the SDK the
 * finished response, as if it had not been. A cloud session's proxy drops a request that sends
 * nothing back for 30 seconds; a streamed one sends events from the start. Same model, prompt and
 * options: only `stream: true` is added, so what is recorded is what a plain request would get.
 *
 * On only in a process that calls setStreaming(true): the eval scripts, for their recordings. Nothing
 * in the app calls it, and no environment variable can turn it on.
 */
let streaming = false;
export const setStreaming = (on: boolean) => void (streaming = on);
export const streamingOn = () => streaming;

type Fetch = typeof globalThis.fetch;

export function streamingFetch(base: Fetch = globalThis.fetch): Fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (init?.method !== "POST" || typeof init.body !== "string" || !/\/responses$/.test(new URL(url).pathname)) return base(input, init);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (body.stream) return base(input, init);
    const res = await base(input, { ...init, body: JSON.stringify({ ...body, stream: true }) });
    if (!res.ok || !res.body) return res;
    return finished(await res.text(), res.headers);
  };
}

/** The last event that settles the response: completed or incomplete hands it back, failed or error is an error. */
export function finished(sse: string, headers: Headers): Response {
  // The length and encoding belonged to the event stream, not to this body.
  const json = new Headers(headers);
  json.delete("content-length");
  json.delete("content-encoding");
  json.set("content-type", "application/json");
  for (const block of sse.split(/\n\n/).reverse()) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data || data === "[DONE]") continue;
    const event = JSON.parse(data) as { type?: string; response?: { error?: unknown }; error?: unknown };
    if (event.type === "response.completed" || event.type === "response.incomplete") return new Response(JSON.stringify(event.response), { status: 200, headers: json });
    if (event.type === "response.failed") return new Response(JSON.stringify({ error: event.response?.error ?? { message: "The response failed." } }), { status: 500, headers: json });
    if (event.type === "error") return new Response(JSON.stringify({ error: event.error ?? event }), { status: 500, headers: json });
  }
  return new Response(JSON.stringify({ error: { message: "The stream ended before the response was finished." } }), { status: 502, headers: json });
}
