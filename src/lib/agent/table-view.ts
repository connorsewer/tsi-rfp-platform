import { createHash } from "node:crypto";

/**
 * D-192 (MCP Apps, spec 2026-01-26). The view a host draws `show_table`'s result with: one static
 * page, the same bytes for everyone but the app's own origin, holding no record, key or token. Its
 * data comes only in the tool result the host passes it. It speaks the spec's JSON-RPC over
 * postMessage, with exactly three messages of its own: `ui/initialize` (then `initialized`),
 * `ui/notifications/size-changed` and `ui/open-link`. Everything it is sent is treated as hostile
 * (review H5): only the parent frame is heard, a result is checked whole before anything is
 * drawn, and the host's theme passes only as allowlisted variables with safe values. Text is set
 * as text, never as markup; links go only to the app's own pages.
 *
 * A leaf: it imports nothing of the app's, so the browser check (tests/e2e/mcp-app-table.spec.ts)
 * frames the very page the server serves.
 */

export const TABLE_RESOURCE = "ui://tsi-rfx/table.html";
export const TABLE_MIME = "text/html;profile=mcp-app";
/** Ask's table limits (`ROWS_MAX`, `COLUMNS_MAX` in lib/ask/blocks.ts; table-view.test.ts holds them equal): a result past them draws nothing. */
export const VIEW_ROWS_MAX = 25;
export const VIEW_COLUMNS_MAX = 5;

/** The host variables the view reads (the spec's standard names), and nothing else of the host's styles. */
const VARIABLES = [
  "--color-background-primary",
  "--color-background-secondary",
  "--color-text-primary",
  "--color-text-secondary",
  "--color-text-info",
  "--color-border-primary",
  "--font-sans",
  "--font-text-xs-size",
  "--font-text-sm-size",
  "--font-text-md-size",
  "--font-text-sm-line-height",
  "--font-weight-medium",
  "--font-weight-semibold",
];

/** A value inside the one script, as JSON, with `<` escaped so no value can close the script (review H7). */
const baked = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** The view's one script, for `origin`. Its exact bytes are what the page's CSP hashes. */
export function tableScript(origin: string | null): string {
  return String.raw`
(function () {
  "use strict";
  var ORIGIN = ${baked(origin)};
  var ROWS_MAX = ${VIEW_ROWS_MAX};
  var COLUMNS_MAX = ${VIEW_COLUMNS_MAX};
  var TEXT_MAX = 4000;
  var TYPES = ["text", "number", "date", "state", "id", "outside"];
  var VARIABLES = ${baked(VARIABLES)};
  var host = window.parent;
  var root = document.getElementById("table");
  var nextId = 1;
  var initId = null;

  function send(message) { host.postMessage(message, "*"); }
  function request(method, params) { var id = nextId++; send({ jsonrpc: "2.0", id: id, method: method, params: params }); return id; }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params }); }
  function answer(id, result) { send({ jsonrpc: "2.0", id: id, result: result }); }
  function unknown(id) { send({ jsonrpc: "2.0", id: id, error: { code: -32601, message: "Method not found" } }); }

  function isText(v, max) { return typeof v === "string" && v.length <= max; }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isCell(c) {
    if (c === null) return true;
    if (typeof c === "number") return isFinite(c);
    if (typeof c === "string") return c.length <= TEXT_MAX;
    return !!c && typeof c === "object" && !Array.isArray(c) && c.untrusted === true && isText(c.text, TEXT_MAX) && isText(c.source, 40);
  }
  function isBlock(b) {
    if (!b || typeof b !== "object" || b.kind !== "table") return false;
    if (!isText(b.title, 80) || !isText(b.page, 80) || !isText(b.opens, 500)) return false;
    if (!(b.quoted === null || isText(b.quoted, 200)) || typeof b.total !== "number" || !isFinite(b.total)) return false;
    if (!Array.isArray(b.columns) || b.columns.length < 1 || b.columns.length > COLUMNS_MAX) return false;
    for (var i = 0; i < b.columns.length; i++) {
      var col = b.columns[i];
      if (!col || typeof col !== "object" || !isText(col.key, 40) || !isText(col.label, 120) || TYPES.indexOf(col.type) < 0) return false;
    }
    if (!Array.isArray(b.rows) || b.rows.length > ROWS_MAX) return false;
    for (var r = 0; r < b.rows.length; r++) {
      var row = b.rows[r];
      if (!row || typeof row !== "object" || !(row.href === null || isText(row.href, 500))) return false;
      if (!row.cells || typeof row.cells !== "object" || Array.isArray(row.cells)) return false;
      for (var c = 0; c < b.columns.length; c++) if (!isCell(own(row.cells, b.columns[c].key) ? row.cells[b.columns[c].key] : null)) return false;
    }
    return true;
  }

  // A page of the app, by its path: never a full address, a review link or a welcome link.
  function appUrl(path) {
    if (!ORIGIN || typeof path !== "string" || path.charAt(0) !== "/" || path.charAt(1) === "/" || path.charAt(1) === "\\") return null;
    var url;
    try { url = new URL(path, ORIGIN); } catch (e) { return null; }
    if (url.origin !== ORIGIN || /^\/(r|welcome)(\/|$)/.test(url.pathname)) return null;
    return url.href;
  }
  function link(text, path) {
    var url = appUrl(path);
    if (!url) return document.createTextNode(text);
    var a = document.createElement("a");
    a.setAttribute("href", url);
    a.textContent = text;
    a.addEventListener("click", function (event) { event.preventDefault(); request("ui/open-link", { url: url }); });
    return a;
  }
  function element(tag, text, className) {
    var el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function cellText(c) { return c === null ? "—" : typeof c === "object" ? c.text : String(c); }
  function clear() { while (root.firstChild) root.removeChild(root.firstChild); }

  function draw(b) {
    var title = element("h2");
    title.appendChild(link(b.title, b.opens));
    root.appendChild(title);
    var scroll = element("div", undefined, "scroll");
    var table = element("table");
    var head = element("tr");
    for (var i = 0; i < b.columns.length; i++) {
      var th = element("th", b.columns[i].label, b.columns[i].type === "number" ? "number" : "");
      th.setAttribute("scope", "col");
      head.appendChild(th);
    }
    var thead = element("thead");
    thead.appendChild(head);
    table.appendChild(thead);
    var body = element("tbody");
    for (var r = 0; r < b.rows.length; r++) {
      var row = b.rows[r];
      var tr = element("tr");
      for (var c = 0; c < b.columns.length; c++) {
        var col = b.columns[c];
        var value = own(row.cells, col.key) ? row.cells[col.key] : null;
        var td = element("td", undefined, col.type === "number" ? "number" : "");
        td.appendChild(c === 0 && row.href ? link(cellText(value), row.href) : document.createTextNode(cellText(value)));
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    scroll.appendChild(table);
    root.appendChild(scroll);
    root.appendChild(element("p", b.rows.length < b.total ? b.rows.length + " of " + b.total + "." : "All " + b.total + "."));
    if (b.quoted) root.appendChild(element("p", b.quoted));
  }

  function safe(v) { return v.length <= 200 && /^[a-zA-Z0-9#%.,()\s"'_\/+-]*$/.test(v) && !/url\(|expression|image|attr\(|\/\*/i.test(v); }
  function context(c) {
    if (!c || typeof c !== "object") return;
    if (c.theme === "light" || c.theme === "dark") document.documentElement.setAttribute("data-theme", c.theme);
    var vars = c.styles && typeof c.styles === "object" ? c.styles.variables : null;
    if (!vars || typeof vars !== "object") return;
    for (var i = 0; i < VARIABLES.length; i++) {
      var v = own(vars, VARIABLES[i]) ? vars[VARIABLES[i]] : null;
      if (typeof v === "string" && safe(v)) document.documentElement.style.setProperty(VARIABLES[i], v);
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== host) return;
    var m = event.data;
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return;
    if (typeof m.method !== "string") {
      if (initId !== null && m.id === initId) {
        initId = null;
        if (m.result && typeof m.result === "object") context(m.result.hostContext);
        notify("ui/notifications/initialized", {});
      }
      return;
    }
    if (m.id !== undefined && m.id !== null) {
      if (m.method === "ui/resource-teardown" || m.method === "ping") answer(m.id, {});
      else unknown(m.id);
      return;
    }
    if (m.method === "ui/notifications/tool-result") {
      var p = m.params;
      clear();
      if (p && typeof p === "object" && p.isError !== true && isBlock(p.structuredContent)) draw(p.structuredContent);
      return;
    }
    if (m.method === "ui/notifications/host-context-changed") context(m.params);
  });

  var last = -1;
  function size() {
    var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    notify("ui/notifications/size-changed", { height: height });
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(size).observe(document.documentElement);

  initId = request("ui/initialize", { appInfo: { name: "TSI RFX table", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" });
})();
`;
}

const STYLE = `
:root{color-scheme:light;--bg:var(--color-background-primary,#ffffff);--head:var(--color-background-secondary,#f5f4f0);--fg:var(--color-text-primary,#1d1d1b);--muted:var(--color-text-secondary,#5c5b56);--link:var(--color-text-info,#1d5bbf);--line:var(--color-border-primary,#e2e0d9)}
:root[data-theme="dark"]{color-scheme:dark;--bg:var(--color-background-primary,#1c1c1a);--head:var(--color-background-secondary,#252522);--fg:var(--color-text-primary,#ecebe6);--muted:var(--color-text-secondary,#a6a49c);--link:var(--color-text-info,#8fb8f6);--line:var(--color-border-primary,#3b3a36)}
body{margin:0;background:var(--bg);color:var(--fg);font-family:var(--font-sans,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);font-size:var(--font-text-sm-size,14px);line-height:var(--font-text-sm-line-height,1.45)}
main{padding:12px 14px}
h2{margin:0 0 8px;font-size:var(--font-text-md-size,15px);font-weight:var(--font-weight-semibold,600);text-wrap:balance}
a{color:var(--link);text-decoration:underline;text-underline-offset:2px}
a:focus-visible{outline:2px solid var(--link);outline-offset:2px;border-radius:2px}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
th{background:var(--head);color:var(--muted);font-size:var(--font-text-xs-size,12px);font-weight:var(--font-weight-medium,500)}
.number{text-align:right}
p{margin:8px 0 0;color:var(--muted);font-size:var(--font-text-xs-size,12px)}
`;

/** The page's own CSP (review H8), with the script's hash. The host enforces the resource's empty csp as well. */
export const cspFor = (script: string) => `default-src 'none'; script-src 'sha256-${createHash("sha256").update(script, "utf8").digest("base64")}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;

/** The view's whole page, for `origin`. */
export function tableHtml(origin: string | null): string {
  const script = tableScript(origin);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${cspFor(script)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Table</title>
<style>${STYLE}</style>
</head>
<body>
<main id="table"></main>
<script>${script}</script>
</body>
</html>
`;
}

/** What `resources/read` returns for the view: the page, no network, no frames, a border from the host. */
export function tableResource(origin: string | null) {
  return { uri: TABLE_RESOURCE, mimeType: TABLE_MIME, text: tableHtml(origin), _meta: { ui: { csp: {}, prefersBorder: true } } };
}
