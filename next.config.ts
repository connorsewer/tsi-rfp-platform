import type { NextConfig } from "next";
import { UPLOAD_LIMIT_MB } from "./src/lib/ingest/upload-limits";

/**
 * Sent with every response (D-052). Review links carry their token in the address, so no page
 * passes its address on to a site it links to, and no other site can frame a page to trick a
 * click. The script policy is set per request by `src/lib/shell/csp.ts` (D-110). The static
 * Content-Security-Policy here is a second header on purpose: its four directives stay enforced
 * even while `CSP` is report-only, so turning reports on never loosens framing or form posts.
 */
const SECURITY_HEADERS = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

// Real packages run to tens of MB. src/proxy.ts refuses larger posts, and posts without files
// far sooner (src/lib/shell/request-guard.ts).
const nextConfig: NextConfig = {
  // CLAUDE.md points agents at node_modules/next/dist/docs; without this, `next dev` writes its own agent file into the repo.
  agentRules: false,
  // CI runs `npm run typecheck` on the same tree just before it builds and sets CI_TYPECHECKED, so the
  // build doesn't type-check a second time (D-237). Every other build, Railway's included, still does.
  typescript: { ignoreBuildErrors: process.env.CI_TYPECHECKED === "1" },
  // exceljs is loaded from node_modules at run time, not bundled: its unzipper names an optional
  // S3 client that the bundler would otherwise try to resolve.
  serverExternalPackages: ["exceljs"],
  experimental: {
    serverActions: { bodySizeLimit: `${UPLOAD_LIMIT_MB}mb` },
    proxyClientMaxBodySize: `${UPLOAD_LIMIT_MB}mb`,
  },
  // Audit P6: People moved to its own top-level route to match the rail. D-135: Settings › Zoho
  // and the CSV download became CRM, so old bookmarks still land.
  async redirects() {
    return [
      { source: "/settings/people", destination: "/people", permanent: false },
      // D-251: Label reads and Label claim checks are one page with two cards.
      { source: "/settings/system/cases", destination: "/settings/system/labels#reads", permanent: false },
      { source: "/settings/zoho", destination: "/settings/crm", permanent: true },
      { source: "/rfps/:rfp_id/export/zoho", destination: "/rfps/:rfp_id/export/crm", permanent: true },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
