import { NextResponse, type NextRequest } from "next/server";
import { checkSiteGate } from "@/lib/shell/site-gate";

/**
 * The top bar is rendered by the root layout, which cannot see a nested route's params.
 * This hands it the current path so it can name the RFP the person is inside.
 * On a hosted copy it also enforces the SITE_PASSWORD gate (src/lib/shell/site-gate.ts).
 * Next 16 renamed the middleware convention to proxy.
 */
export default function proxy(request: NextRequest) {
  if (checkSiteGate(request.nextUrl.pathname, request.headers.get("authorization")) === "challenge") {
    return new NextResponse("Sign in to use the TSI RFX workspace.", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="TSI RFX", charset="UTF-8"' },
    });
  }
  const headers = new Headers(request.headers);
  headers.set("x-pathname", request.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/((?!_next|favicon.ico|brand).*)" };
