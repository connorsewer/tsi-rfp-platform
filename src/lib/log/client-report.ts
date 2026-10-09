/**
 * G-14b. What a page's error boundary sends home: name, message, stack and the path without its
 * query. Only errors born in the browser: one with a digest came from the server, which already
 * logged it under that reference (instrumentation.ts onRequestError). Once per error, and never a
 * reason for the page to fail again.
 */
const sent = new WeakSet<Error>();

export function reportClientError(error: Error & { digest?: string }): void {
  if (typeof window === "undefined" || error.digest || sent.has(error)) return;
  sent.add(error);
  try {
    void fetch("/api/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: error.name, message: error.message, stack: error.stack, path: window.location.pathname }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Nothing to do: the page already says what happened.
  }
}
