import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { COLUMNS_MAX, ROWS_MAX } from "@/lib/ask/blocks";
import { appOrigin } from "./table-op";
import { cspFor, TABLE_MIME, TABLE_RESOURCE, tableHtml, tableResource, tableScript, VIEW_COLUMNS_MAX, VIEW_ROWS_MAX } from "./table-view";

// D-192 (review H5 to H8): the MCP Apps view, read as text. tests/e2e/mcp-app-table.spec.ts runs it in Chromium.

const ORIGIN = "https://rfx.example";
const html = tableHtml(ORIGIN);
const script = html.slice(html.indexOf("<script>") + "<script>".length, html.indexOf("</script>"));
const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
const hashOf = (text: string) => createHash("sha256").update(text, "utf8").digest("base64");

describe("the table view's page", () => {
  it("has one script, whose exact bytes its own CSP hashes, and nothing else may run or load", () => {
    expect(html.split("<script").length - 1).toBe(1);
    expect(html.split("</script").length - 1).toBe(1);
    expect(script).toBe(tableScript(ORIGIN));
    expect(csp).toBe(`default-src 'none'; script-src 'sha256-${hashOf(script)}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`);
    expect(csp).toBe(cspFor(script));
    // One byte changed and the hash no longer admits it.
    expect(csp).not.toContain(hashOf(`${script} `));
  });

  it("builds nothing from markup, opens no window, sends no form and calls no tool", () => {
    for (const banned of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "srcdoc", "window.open", "location.", "location =", "<form", "tools/call", "ui/message", "ui/update-model-context", "styles.css", ".fonts"])
      expect(html, banned).not.toContain(banned);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    // The one link builder sets the one href.
    expect(script.split('setAttribute("href"').length - 1).toBe(1);
    // Exactly three messages of its own: initialize then initialized, its height, a link to open.
    const sent = [...script.matchAll(/(?:request|notify)\("([^"]+)"/g)].map((m) => m[1]).sort();
    expect(sent).toEqual(["ui/initialize", "ui/notifications/initialized", "ui/notifications/size-changed", "ui/open-link"]);
  });

  it("names no address but the app's own, baked in as JSON that can't close the script", () => {
    expect([...html.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0])).toEqual([ORIGIN]);
    const hostile = tableHtml('https://x.example"</script><script>alert(1)</script>');
    expect(hostile.split("</script").length - 1).toBe(1);
    expect(hostile).toContain('"https://x.example\\"\\u003c/script>\\u003cscript>alert(1)\\u003c/script>"');
    expect(tableHtml(null)).toContain("var ORIGIN = null;");
  });

  it("is served as an MCP App with no network and a border, for the app's own origin", () => {
    expect(tableResource(ORIGIN)).toEqual({ uri: TABLE_RESOURCE, mimeType: TABLE_MIME, text: html, _meta: { ui: { csp: {}, prefersBorder: true } } });
    expect(TABLE_MIME).toBe("text/html;profile=mcp-app");
    expect(appOrigin({ APP_URL: "https://rfx.example/app/" })).toBe(ORIGIN);
    expect(appOrigin({ RAILWAY_PUBLIC_DOMAIN: "rfx.example" })).toBe(ORIGIN);
    expect(appOrigin({ APP_URL: "javascript:alert(1)" })).toBeNull();
    expect(appOrigin({})).toBeNull();
  });

  it("keeps Ask's table limits", () => {
    expect([VIEW_ROWS_MAX, VIEW_COLUMNS_MAX]).toEqual([ROWS_MAX, COLUMNS_MAX]);
  });
});
