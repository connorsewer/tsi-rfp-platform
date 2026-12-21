import { NextResponse, type NextRequest } from "next/server";
import { sessionPerson } from "@/lib/auth/accounts";
import { getDb, type Db } from "@/lib/domain/db";
import { DEMO_ACTOR_ID, SESSION_COOKIE, signInOn } from "@/lib/shell/actor";
import { CSP_REPORT_PATH, checkSiteGate, isAgentPath, isReviewPath, openWithoutSession } from "@/lib/shell/site-gate";
import { cspHeaderName, cspMode, cspPolicy, newNonce, NONCE_HEADER } from "@/lib/shell/csp";
import { askedPath, missingRecord } from "@/lib/shell/missing";
import { teamPageInstead } from "@/lib/shell/team-features";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { clientAddress, crossSiteRefusal, formRefusal, isReviewUpload, rateRefusal, signInMissed, signInPassed, signInRetryAfter, signInWait, sizeRefusal, type Refusal } from "@/lib/shell/request-guard";

/**
 * The top bar is rendered by the root layout, which cannot see a nested route's params.
 * This hands it the current path so it can name the RFP the person is inside.
 * On a hosted copy it also enforces the SITE_PASSWORD gate (src/lib/shell/site-gate.ts),
 * and on every copy the request limits (src/lib/shell/request-guard.ts, D-052).
 * Next 16 renamed the middleware convention to proxy.
 */
export default async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const address = clientAddress(request.headers);
  const review = isReviewPath(pathname);
  // Opening the database first puts the request counters in it, so even the first request after a restart sees them.
  const db = getDb();

  if (signInOn()) {
    // D-089. Each person signs in; the site password is not asked for.
    // Open paths aren't a record's page, so they need no person (and don't slide a session).
    const open = openWithoutSession(pathname);
    const person = open ? null : sessionPerson(db, request.cookies.get(SESSION_COOKIE)?.value);
    // D-388: the proxy never stops a request for wrong passwords here. The sign-in page itself counts
    // them (per person and per address) and says how long to wait, with the form still in front of the
    // person; a signed-in session is never stopped by anyone's wrong passwords.
    if (!open && !person) {
      if (request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html")) {
        const to = new URL("/sign-in", request.url);
        if (pathname !== "/") to.searchParams.set("next", pathname + request.nextUrl.search);
        return NextResponse.redirect(to);
      }
      return new NextResponse("Sign in to use Signet.", { status: 401, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    return next(request, pathname, address, review, db, person?.actorId ?? null);
  }

  // With sign-in off the site password is the one password, so a wrong one counts for the address.
  const wait = !review && !isAgentPath(pathname) ? signInWait(address, { shared: "site" }) : null;
  if (wait) return refuse({ status: 429, message: wait, retryAfter: signInRetryAfter(address, { shared: "site" }) });
  const authorization = request.headers.get("authorization");
  const gate = checkSiteGate(pathname, authorization);
  if (gate === "challenge") {
    // The browser's first request carries no password; only a wrong one counts.
    if (authorization) signInMissed(address, { shared: "site" });
    return new NextResponse("Sign in to use Signet.", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Signet", charset="UTF-8"' },
    });
  }
  if (gate === "allowed") signInPassed(address, { shared: "site" });
  // With sign-in off, everyone past the site password is the demo actor (shell/me.ts).
  return next(request, pathname, address, review, db, DEMO_ACTOR_ID);
}

async function next(request: NextRequest, pathname: string, address: string, review: boolean, db: Db, actorId: string | null) {
  const refusal =
    crossSiteRefusal(request.method, request.headers, { exempt: isAgentPath(pathname) || review || pathname === CSP_REPORT_PATH, signedIn: signedIn(request) }) ??
    rateRefusal(request.method, address, { review, cspReport: pathname === CSP_REPORT_PATH }) ??
    sizeRefusal(request.method, pathname, request.headers, { review }) ?? (isReviewUpload(pathname) ? null : await formCheck(request));
  if (refusal) return refuse(refusal);
  const instead = request.method === "GET" ? teamPageInstead(pathname, teamFeaturesOn()) : null;
  if (instead) return NextResponse.redirect(new URL(instead, request.url));

  const headers = new Headers(request.headers);
  headers.set("x-pathname", pathname);
  // D-110: a nonce per page. Next.js reads the policy off the request to stamp its own scripts.
  // Past the gates, a page for a record that was never there (or someone else's practice RFP, D-132) renders the not-found page with a real 404,
  // by a rewrite to a path no route matches. The address bar keeps the URL the person asked for.
  const missing = (request.method === "GET" || request.method === "HEAD") && missingRecord(db, pathname, actorId);
  // The address asked for rides along to the not-found page so the shell draws the page the browser shows (shell/address.tsx).
  const asked = askedPath(db, pathname, request.headers.get("x-asked-path"), missing, actorId);
  headers.delete("x-asked-path");
  if (asked) headers.set("x-asked-path", asked);
  const pass = (init: { request: { headers: Headers } }) => (missing ? NextResponse.rewrite(new URL(`/_missing${request.nextUrl.search}`, request.url), init) : NextResponse.next(init));
  const header = cspHeaderName(cspMode());
  if (!header) return pass({ request: { headers } });
  const nonce = newNonce();
  const policy = cspPolicy(nonce);
  headers.set(NONCE_HEADER, nonce);
  headers.set(header, policy);
  const response = pass({ request: { headers } });
  response.headers.set(header, policy);
  return response;
}

/** Proxy buffers the body so it can be read here and again by the action (proxyClientMaxBodySize). */
async function formCheck(request: NextRequest): Promise<Refusal | null> {
  if (request.method !== "POST") return null;
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return null;
  try {
    return formRefusal(await request.clone().formData());
  } catch {
    // Not a form Next can read either; the action reports it.
    return null;
  }
}

/** Whether the request carries a session or a password; a write with either must name its page's origin. */
const signedIn = (request: NextRequest) => request.cookies.has(SESSION_COOKIE) || request.headers.has("authorization");

function refuse(r: Refusal): NextResponse {
  const headers: Record<string, string> = { "Content-Type": "text/plain; charset=utf-8" };
  if (r.retryAfter) headers["Retry-After"] = String(r.retryAfter);
  return new NextResponse(r.message, { status: r.status, headers });
}

export const config = { matcher: "/((?!_next|favicon.ico|brand).*)" };
