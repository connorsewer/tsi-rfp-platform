/**
 * D-110. The page script policy. Every page gets a fresh nonce; only scripts carrying it, and
 * what they load ('strict-dynamic'), run. Next.js puts the nonce on its own scripts when it sees
 * the policy on the request; the layout puts it on the theme script.
 *
 * `CSP=enforce` blocks anything else. The default reports only (browsers log what they would
 * have blocked, nothing breaks), and `CSP=off` sends none. Frame, base, form and object rules
 * stay enforced from next.config.ts whatever the mode.
 */
export type CspMode = "off" | "report" | "enforce";

export const cspMode = (value = process.env.CSP): CspMode => (value === "enforce" ? "enforce" : value === "off" ? "off" : "report");

export const NONCE_HEADER = "x-nonce";

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function cspPolicy(nonce: string, dev = process.env.NODE_ENV === "development"): string {
  return [
    "default-src 'self'",
    // React's dev overlay evaluates code; production never does.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Components set inline style attributes (widths, meters); styles can't run code.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // G-32a: what it blocks (or would block) is posted here, redacted and counted on Settings › System.
    "report-uri /api/csp-report",
  ].join("; ");
}

/** The header to send for the mode, or null when off. */
export function cspHeaderName(mode: CspMode): string | null {
  return mode === "enforce" ? "Content-Security-Policy" : mode === "report" ? "Content-Security-Policy-Report-Only" : null;
}
