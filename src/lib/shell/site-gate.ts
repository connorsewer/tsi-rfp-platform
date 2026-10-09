import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Password gate for a shared, hosted copy of the app (docs/DEPLOY.md). Off unless
 * SITE_PASSWORD is set, so the laptop runs exactly as before. HTTP Basic auth: the
 * browser asks once and remembers it, on desktop and phone alike. Any username works.
 *
 * Review links (/r/<token>, D-018) stay open: the token is the credential there, and
 * the reviewer is not given the site password. Their server actions post to the same path.
 */
const OPEN_PREFIXES = ["/r/"];

export type GateResult = "open" | "allowed" | "challenge";

export function checkSiteGate(pathname: string, authorization: string | null, password = process.env.SITE_PASSWORD): GateResult {
  if (!password) return "open";
  if (isReviewPath(pathname) || isAgentPath(pathname) || pathname === HEALTH_PATH || pathname === SECURITY_TXT_PATH || pathname === CSP_REPORT_PATH || pathname.startsWith("/welcome/")) return "open";
  return hasSiteAccess(authorization, password) ? "allowed" : "challenge";
}

/**
 * D-079. The agent endpoint takes an agent key instead of the site password, and checks it
 * itself (src/app/api/mcp/route.ts). The key opens nothing else, and the password opens nothing here.
 */
export const AGENT_PATH = "/api/mcp";
export const isAgentPath = (pathname: string) => pathname === AGENT_PATH;

/** D-089. Signing in, and the one-time link that sets a password, open without a session. */
export const isSignInPath = (pathname: string) => pathname === "/sign-in" || pathname.startsWith("/welcome/");

/** D-107. Railway's deploy healthcheck carries no password; the route answers only "ok" or 503. */
export const HEALTH_PATH = "/api/health";

/** G-24. Where to report a security problem (RFC 9116); it names nothing about the workspace. */
export const SECURITY_TXT_PATH = "/.well-known/security.txt";

/**
 * G-32a. Browsers post what the page script policy blocked here, without a session or password.
 * The route keeps only the rule and where (redacted) and counts it; it reads and returns nothing.
 */
export const CSP_REPORT_PATH = "/api/csp-report";

/**
 * D-157. With sign-in on, the only paths a request without a session reaches. Each carries its
 * own credential (a review or invite token, an agent key) or none worth having (the healthcheck).
 * Everything else is closed by default; route-gates.test.ts holds every page and route to this.
 */
export function openWithoutSession(pathname: string): boolean {
  return isReviewPath(pathname) || isAgentPath(pathname) || isSignInPath(pathname) || pathname === HEALTH_PATH || pathname === SECURITY_TXT_PATH || pathname === CSP_REPORT_PATH;
}

/** The paths an outside reviewer opens without the site password. */
export function isReviewPath(pathname: string): boolean {
  return OPEN_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * Whether a request carries the site password, whatever path it came in on (D-046). A server
 * action runs under the path it is posted to, so one the shell bundles (⌘K search) can be
 * posted to an open review path. Anything that reads workspace data checks this itself.
 */
export function hasSiteAccess(authorization: string | null, password = process.env.SITE_PASSWORD): boolean {
  if (!password) return true;
  const given = basicPassword(authorization);
  return given !== null && sameSecret(given, password);
}

function basicPassword(header: string | null): string | null {
  if (!header?.startsWith("Basic ")) return null;
  const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon === -1 ? null : decoded.slice(colon + 1);
}

// Hash first so the comparison is constant-time whatever the lengths. NFC, so an accented or
// emoji password typed on a Mac matches the same characters set on the server.
function sameSecret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s.normalize("NFC")).digest();
  return timingSafeEqual(digest(a), digest(b));
}
