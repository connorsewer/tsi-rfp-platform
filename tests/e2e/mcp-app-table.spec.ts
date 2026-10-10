import { expect, test, type Page } from "@playwright/test";
import { tableHtml } from "../../src/lib/agent/table-view";
import { checkA11y } from "./axe";

/**
 * D-192 (review H9). The MCP Apps view show_table is drawn with, in Chromium, framed as a host
 * frames it: sandboxed with scripts and nothing else. This page plays the host, answers
 * ui/initialize with a hostile theme, and checks what the view draws, refuses and sends.
 */

const ORIGIN = "https://rfx.example";
const RFP = "/rfps/0f0e0d0c-0000-4000-8000-000000000001";
const PLANTED = `<img src=x onerror="parent.postMessage('pwned','*')">`;

const block = {
  kind: "table",
  title: "Requirements",
  page: "Requirements",
  opens: `${RFP}/requirements`,
  columns: [
    { key: "label", label: "No.", type: "id" },
    { key: "text", label: "Requirement, buyer's words", type: "outside" },
    { key: "count", label: "Count", type: "number" },
  ],
  rows: [
    { href: `${RFP}/requirements?req=1`, cells: { label: "#1", text: { untrusted: true, source: "buyer_file", text: PLANTED }, count: 3 } },
    { href: "/r/review-token-1", cells: { label: "#2", text: "A review link is never a link here.", count: 1 } },
    { href: "//evil.example/x", cells: { label: "#3", text: "Nor is another site.", count: null } },
    { href: null, cells: { label: "#4", text: "No link at all.", count: 0 } },
  ],
  total: 9,
  quoted: "Quoted from an RFP's own files.",
  says: "Requirements: 4 of 9 requirements on Requirements.",
};

const hostContext = {
  theme: "dark",
  styles: {
    variables: {
      "--color-background-primary": "#101010",
      "--color-text-primary": "url(https://evil.example/x.png)",
      "--font-sans": "Evil; } body { display: none",
      "--color-text-secondary": "expression(alert(1))",
      "--not-a-host-variable": "red",
    },
    css: { fonts: "@font-face { font-family: Evil; src: url(https://evil.example/f.woff) }" },
  },
};

type Sent = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number } };

/** A host page framing the view as hosts do, answering initialize and open-link, keeping every message the view sends. */
async function host(page: Page) {
  await page.setContent(`<!doctype html><html lang="en"><head><title>Host</title></head><body><main><iframe id="view" title="Table" sandbox="allow-scripts" style="width:640px;height:480px;border:0"></iframe></main></body></html>`);
  await page.evaluate(
    ({ html, context }) => {
      const w = window as unknown as { got: unknown[]; send(m: unknown): void };
      const frame = document.getElementById("view") as HTMLIFrameElement;
      w.got = [];
      w.send = (m) => frame.contentWindow!.postMessage(m, "*");
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow) return;
        w.got.push(e.data);
        const m = e.data as { id?: number; method?: string };
        if (m.method === "ui/initialize") w.send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "probe", version: "1" }, hostCapabilities: {}, hostContext: context } });
        if (m.method === "ui/open-link") w.send({ jsonrpc: "2.0", id: m.id, result: {} });
      });
      frame.srcdoc = html;
    },
    { html: tableHtml(ORIGIN), context: hostContext },
  );
  const view = page.frameLocator("#view");
  const got = () => page.evaluate(() => (window as unknown as { got: Sent[] }).got);
  const send = (m: unknown) => page.evaluate((message) => (window as unknown as { send(m: unknown): void }).send(message), m);
  await expect.poll(async () => (await got()).map((m) => m.method)).toContain("ui/notifications/initialized");
  return { view, got, send };
}

test("the MCP Apps table view draws only a whole table, as text, and opens only the app", async ({ page }, testInfo) => {
  const { view, got, send } = await host(page);

  // The host's theme: dark, and only an allowlisted variable with a safe value; its CSS strings never.
  const root = view.locator("html");
  await expect(root).toHaveAttribute("data-theme", "dark");
  const vars = await root.evaluate((el) => {
    const style = getComputedStyle(el);
    return ["--color-background-primary", "--color-text-primary", "--font-sans", "--color-text-secondary", "--not-a-host-variable"].map((k) => style.getPropertyValue(k).trim());
  });
  expect(vars).toEqual(["#101010", "", "", "", ""]);
  await expect(view.locator("style")).toHaveCount(1);
  await expect(view.locator("link, img, iframe, form")).toHaveCount(0);

  // Tool input is ignored, and a result that isn't a whole table draws nothing.
  await send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { page: "/today" } } });
  await send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ...block, rows: "not rows" } } });
  await send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ...block, rows: Array.from({ length: 26 }, () => block.rows[3]) } } });
  await send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { isError: true, structuredContent: block } });
  await expect(view.locator("main")).toBeEmpty();

  await send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: JSON.stringify(block) }], structuredContent: block } });
  await expect(view.locator("tbody tr")).toHaveCount(4);
  await checkA11y(page, "mcp-app:table", testInfo);
  // Outside words are text: the planted tag is shown, never made.
  await expect(view.locator("tbody tr").first().locator("td").nth(1)).toHaveText(PLANTED);
  await expect(view.locator("img")).toHaveCount(0);
  await expect(view.getByText("4 of 9.")).toBeVisible();
  await expect(view.getByText("Quoted from an RFP's own files.")).toBeVisible();

  // Links: the title and a row of the app's own, as real hrefs on the app's origin; a review link, another site and no href are text.
  await expect(view.getByRole("link", { name: "Requirements" })).toHaveAttribute("href", `${ORIGIN}${RFP}/requirements`);
  await expect(view.getByRole("link", { name: "#1" })).toHaveAttribute("href", `${ORIGIN}${RFP}/requirements?req=1`);
  await expect(view.getByRole("link")).toHaveCount(2);

  // A press asks the host to open the page, and the view stays where it is.
  await view.getByRole("link", { name: "#1" }).click();
  await expect.poll(async () => (await got()).filter((m) => m.method === "ui/open-link").map((m) => m.params)).toEqual([{ url: `${ORIGIN}${RFP}/requirements?req=1` }]);
  await expect(view.locator("tbody tr")).toHaveCount(4);

  // The host's own requests: teardown and ping are answered, anything else is a method it doesn't have.
  await send({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} });
  await send({ jsonrpc: "2.0", id: 100, method: "ui/resource-teardown", params: {} });
  await expect.poll(async () => (await got()).filter((m) => m.id === 99 || m.id === 100).map((m) => [m.id, m.error?.code ?? m.result])).toEqual([
    [99, -32601],
    [100, {}],
  ]);

  // It said its height, and nothing it sent was anything but its three messages and those answers.
  const sent = await got();
  expect(sent.some((m) => m.method === "ui/notifications/size-changed" && Number(m.params?.height) > 0)).toBe(true);
  expect([...new Set(sent.flatMap((m) => (m.method ? [m.method] : [])))].sort()).toEqual(["ui/initialize", "ui/notifications/initialized", "ui/notifications/size-changed", "ui/open-link"]);
  expect(JSON.stringify(sent)).not.toContain("pwned");
});
