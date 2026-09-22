import { NextResponse, type NextRequest } from "next/server";

/**
 * The top bar is rendered by the root layout, which cannot see a nested route's params.
 * This hands it the current path so it can name the RFP the person is inside.
 * Next 16 renamed the middleware convention to proxy.
 */
export default function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("x-pathname", request.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/((?!_next|favicon.ico|brand).*)" };
