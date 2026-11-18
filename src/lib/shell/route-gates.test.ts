import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { checkSiteGate, openWithoutSession } from "./site-gate";

/**
 * D-157. One deny-by-default gate in front of every page, route handler and download URL:
 * src/proxy.ts asks for the site password (sign-in off) or a session (sign-in on) everywhere
 * except the paths listed here. A new page or route is closed unless it is added below with the
 * credential it checks itself. Server actions are held by action-gates.test.ts and me.test.ts.
 */
const OPEN_WITH_PASSWORD: Record<string, string> = {
  "/r/[token]": "review link: the token is the credential (D-018)",
  "/r/[token]/file/[checksum]": "a routed intake item's file: the link's token is the credential (D-176)",
  "/r/[token]/document/[expert_document_id]": "the file a document was sent from, to the expert its link names: the link's token is the credential (D-270)",
  "/r/[token]/document/[expert_document_id]/pages": "a form's own pages, cut from the file it was linked to, for the expert filling it in: the link's token is the credential (D-412)",
  "/r/[token]/upload": "a file an expert sends on their link: the link's token is the credential, checked live and not moot before the body is read (D-337)",
  "/welcome/[token]": "invite link: the token is the credential (D-089)",
  "/api/health": "Railway's healthcheck: answers only ok or 503 (D-107)",
  "/api/mcp": "agent endpoint: checks its own agent key (D-079)",
  "/.well-known/security.txt": "where to report a security problem: names nothing about the workspace (G-24)",
  "/api/csp-report": "the browser's page script policy reports: kept redacted and counted, reads and returns nothing (G-32a)",
};
const OPEN_WITH_SIGN_IN: Record<string, string> = {
  ...OPEN_WITH_PASSWORD,
  "/sign-in": "signing in",
};

/** The proxy skips these prefixes (its matcher), so no page or route may live under them. */
const UNGATED_PREFIXES = ["/_next", "/favicon.ico", "/brand"];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** Every URL the app serves, as its route pattern: pages and route handlers. */
function routePatterns(): string[] {
  const app = join(process.cwd(), "src", "app");
  return files(app)
    .filter((f) => /[/\\](page\.tsx|route\.ts)$/.test(f))
    .map((f) => {
      const segments = relative(app, f).split(sep).slice(0, -1).filter((s) => !/^\(.*\)$/.test(s));
      return "/" + segments.join("/");
    })
    .map((p) => (p === "/" ? p : p.replace(/\/$/, "")));
}

/** A concrete path for a pattern, so the gate sees what a browser would send. */
const sample = (pattern: string) => pattern.replace(/\[\[?\.{0,3}([^\]]+)\]\]?/g, "x1");

describe("route gates", () => {
  const patterns = routePatterns();

  it("finds the pages and routes", () => {
    expect(patterns.length).toBeGreaterThan(40);
    expect(patterns).toContain("/rfps/[rfp_id]/export/word");
  });

  it("asks for the site password on every path but the listed ones", () => {
    const wrong = patterns.filter((p) => {
      const open = checkSiteGate(sample(p), null, "s3cret") === "open";
      return open !== p in OPEN_WITH_PASSWORD;
    });
    expect(wrong).toEqual([]);
  });

  it("asks for a session on every path but the listed ones, with sign-in on", () => {
    const wrong = patterns.filter((p) => openWithoutSession(sample(p)) !== p in OPEN_WITH_SIGN_IN);
    expect(wrong).toEqual([]);
  });

  it("closes paths that don't exist yet, and near misses of open ones", () => {
    for (const path of ["/new-route", "/api/new", "/api/health/x", "/api/mcp/x", "/rx", "/welcomex", "/sign-in-x"]) {
      expect(checkSiteGate(path, null, "s3cret"), path).toBe("challenge");
      expect(openWithoutSession(path), path).toBe(false);
    }
  });

  it("lists no open path that no longer exists", () => {
    expect(Object.keys(OPEN_WITH_SIGN_IN).filter((p) => !patterns.includes(p))).toEqual([]);
  });

  it("puts nothing under a prefix the proxy skips", () => {
    expect(patterns.filter((p) => UNGATED_PREFIXES.some((x) => p === x || p.startsWith(x + "/")))).toEqual([]);
  });
});
