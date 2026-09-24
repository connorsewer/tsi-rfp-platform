import { NextResponse, type NextRequest } from "next/server";
import { checkSiteGate, isReviewPath } from "@/lib/shell/site-gate";
import { clientAddress, counters, formRefusal, rateRefusal, sizeRefusal, type Refusal } from "@/lib/shell/request-guard";

/**
 * The top bar is rendered by the root layout, which cannot see a nested route's params.
 * This hands it the current path so it can name the RFP the person is inside.
 * On a hosted copy it also enforces the SITE_PASSWORD gate (src/lib/shell/site-gate.ts),
 * and on every copy the request limits (src/lib/shell/request-guard.ts, D-048).
 * Next 16 renamed the middleware convention to proxy.
 */
export default async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const address = clientAddress(request.headers);
  const review = isReviewPath(pathname);

  // Too many wrong passwords: this address waits, whatever it sends next. Review links need none.
  if (!review && counters.failedSignIns.blocked(address)) {
    return refuse({ status: 429, message: "Too many wrong passwords. Wait a few minutes, then try again.", retryAfter: counters.failedSignIns.retryAfter(address) });
  }
  const authorization = request.headers.get("authorization");
  const gate = checkSiteGate(pathname, authorization);
  if (gate === "challenge") {
    // The browser's first request carries no password; only a wrong one counts.
    if (authorization) counters.failedSignIns.hit(address);
    return new NextResponse("Sign in to use the TSI RFX workspace.", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="TSI RFX", charset="UTF-8"' },
    });
  }
  if (gate === "allowed") counters.failedSignIns.reset(address);

  const refusal = rateRefusal(request.method, address, review) ?? sizeRefusal(request.method, pathname, request.headers, review) ?? (await formCheck(request));
  if (refusal) return refuse(refusal);

  const headers = new Headers(request.headers);
  headers.set("x-pathname", pathname);
  return NextResponse.next({ request: { headers } });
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

function refuse(r: Refusal): NextResponse {
  const headers: Record<string, string> = { "Content-Type": "text/plain; charset=utf-8" };
  if (r.retryAfter) headers["Retry-After"] = String(r.retryAfter);
  return new NextResponse(r.message, { status: r.status, headers });
}

export const config = { matcher: "/((?!_next|favicon.ico|brand).*)" };
