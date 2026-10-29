import { currentBuild } from "@/lib/shell/build-id";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Which build this server runs, for a page left open across a deploy (D-335). Behind the same sign-in as the page. */
export function GET() {
  return Response.json({ build: currentBuild() }, { headers: { "Cache-Control": "no-store" } });
}
