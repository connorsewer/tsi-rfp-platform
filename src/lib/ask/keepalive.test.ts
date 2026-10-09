import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withKeepalive } from "./keepalive";

// WO-ask step 1 item 1: the comment that keeps a quiet turn's stream open, and stops with the stream.

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
afterEach(() => vi.useRealTimers());

describe("withKeepalive", () => {
  it("beats while the turn is quiet, sends its events, and stops once the turn's end is saved", async () => {
    let send!: ReadableStreamDefaultController<UIMessageChunk>;
    let saved!: () => void;
    const reader = withKeepalive(new ReadableStream<UIMessageChunk>({ start: (c) => void (send = c) }), new Promise<void>((r) => (saved = r)), 1_000).getReader();
    vi.advanceTimersByTime(1_000);
    expect(text((await reader.read()).value)).toBe(": keepalive\n\n");
    send.enqueue({ type: "start" });
    expect(text((await reader.read()).value)).toBe('data: {"type":"start"}\n\n');
    send.close();
    expect(text((await reader.read()).value)).toBe("data: [DONE]\n\n");
    const end = reader.read();
    saved();
    expect(await end).toEqual({ done: true, value: undefined });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops beating when the turn's stream fails, so no beat writes to a stream that's gone", async () => {
    const reader = withKeepalive(new ReadableStream<UIMessageChunk>({ pull: (c) => c.error(new Error("The model went away.")) }), Promise.resolve(), 1_000).getReader();
    await expect(reader.read()).rejects.toThrow("The model went away.");
    expect(vi.getTimerCount()).toBe(0);
    expect(() => vi.advanceTimersByTime(5_000)).not.toThrow();
  });

  it("stops beating when the person leaves the page", async () => {
    const reader = withKeepalive(new ReadableStream<UIMessageChunk>(), new Promise(() => {}), 1_000).getReader();
    await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });
});
