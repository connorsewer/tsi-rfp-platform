import { securityTxt } from "@/lib/shell/security-txt";

export const dynamic = "force-dynamic";

/** G-24. Open without a session or the site password: it names only where to report a problem. */
export function GET() {
  return new Response(securityTxt(), { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" } });
}
