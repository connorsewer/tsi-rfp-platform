import { JsonToSseTransformStream, type UIMessageChunk } from "ai";

/** Railway's proxy closes a stream that says nothing for a while; a comment this often keeps it open. */
export const KEEPALIVE_MS = 30_000;

/**
 * WO-ask step 1 item 1. A turn's stream as server-sent events, with a comment every 30 seconds
 * while it runs. It ends once the turn's end is saved, so the panel reads the turn back finished.
 * The beat stops when the stream ends, fails or is cancelled, and a beat that finds the stream
 * already closed stops itself, so a timer never writes to a stream that's gone.
 */
export function withKeepalive(stream: ReadableStream<UIMessageChunk>, turnEnded: Promise<unknown>, every = KEEPALIVE_MS): ReadableStream<Uint8Array> {
  const events = stream.pipeThrough(new JsonToSseTransformStream()).getReader();
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          // The stream closed or failed between beats: nothing is left to keep open.
          clearInterval(timer);
        }
      }, every);
    },
    async pull(controller) {
      let over = false;
      try {
        const { done, value } = await events.read();
        if (!done) return controller.enqueue(encoder.encode(value));
        over = true;
        await turnEnded.catch(() => undefined);
        controller.close();
      } catch (err) {
        // The turn's stream failed, or the person left meanwhile: the panel reads the turn back by its id.
        over = true;
        controller.error(err);
      } finally {
        if (over) clearInterval(timer);
      }
    },
    cancel(reason) {
      clearInterval(timer);
      // The person left the page; the turn runs on and is saved as it goes.
      void events.cancel(reason);
    },
  });
}
