import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { carriedClick, dockParams, keepDock, neverCarries, type Anchor, type Click } from "./keep-dock";

// R1: while Ask is open, moving through the app keeps it open; nothing that leaves the app carries it.

const FROM = "https://app.example/today?ask=c-1&askv=full&ev=e-9";
const open = new URL(FROM).searchParams;
const closed = new URLSearchParams("ev=e-9");

/** Every route under src/app as its URL pattern, with [segment] as a stand-in id. */
function routes(file: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === file)
        out.push(
          "/" +
            path
              .relative("src/app", dir)
              .split(path.sep)
              .filter((s) => s && !/^\(.*\)$/.test(s))
              .map((s) => (/^\[.*\]$/.test(s) ? "x1" : s))
              .join("/"),
        );
    }
  };
  walk("src/app");
  return out.map((r) => r.replace(/\/$/, "") || "/");
}

describe("which paths carry Ask", () => {
  it("never carries it to a route handler: a file, a Word copy, a CSV, an /api path", () => {
    const handlers = routes("route.ts");
    expect(handlers.length).toBeGreaterThan(10);
    expect(handlers.filter((r) => !neverCarries(r))).toEqual([]);
  });

  it("carries it to every page in the shell, and to none outside it", () => {
    const outside = (r: string) => /^\/(sign-in|welcome|r)(\/|$)/.test(r);
    const pages = routes("page.tsx");
    expect(pages.filter((r) => !outside(r) && neverCarries(r))).toEqual([]);
    expect(pages.filter((r) => outside(r) && !neverCarries(r))).toEqual([]);
  });
});

describe("keepDock", () => {
  it("carries ask and askv, and leaves Evidence's ev behind", () => {
    expect(dockParams(open)).toEqual([
      ["ask", "c-1"],
      ["askv", "full"],
    ]);
    expect(keepDock("/rfps", open, FROM)).toBe("/rfps?ask=c-1&askv=full");
    expect(keepDock("/rfps/r-1/plan?tab=team#m2", open, FROM)).toBe("/rfps/r-1/plan?tab=team&ask=c-1&askv=full#m2");
    expect(keepDock("plan", new URLSearchParams("ask=c-1"), "https://app.example/rfps/r-1/review?ask=c-1")).toBe("/rfps/r-1/plan?ask=c-1");
  });

  it("changes nothing while Ask is closed", () => {
    expect(dockParams(closed)).toEqual([]);
    expect(dockParams(new URLSearchParams("askv=full"))).toEqual([]);
    expect(keepDock("/rfps", closed, FROM)).toBe("/rfps");
  });

  it("never carries it out of the app, to a download, to /api, sign-in or a review link", () => {
    for (const href of [
      "https://elsewhere.example/rfps",
      "/rfps/r-1/export/word",
      "/content/c-4/word",
      "/settings/system/labels/csv",
      "/api/ask?conversation=c-1",
      "/sign-in",
      "/welcome/t-1",
      "/r/t-2",
      "mailto:nikki@example.com",
    ])
      expect(keepDock(href, open, FROM)).toBe(href);
  });

  it("keeps a destination's own conversation", () => {
    expect(keepDock("/rfps/r-1?ask=c-2", open, FROM)).toBe("/rfps/r-1?ask=c-2");
  });
});

describe("carriedClick", () => {
  const plain: Click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const link = (href: string, extra: Partial<Anchor> = {}): Anchor => ({ href: new URL(href, FROM).href, target: "", download: false, ...extra });

  it("carries a plain click on an in-app link", () => {
    expect(carriedClick(plain, link("/rfps"), open, FROM)).toBe("/rfps?ask=c-1&askv=full");
    expect(carriedClick(plain, link("/rfps", { target: "_self" }), open, FROM)).toBe("/rfps?ask=c-1&askv=full");
  });

  it("leaves the browser's own clicks, a click someone handled, and nothing to carry alone", () => {
    for (const e of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }])
      expect(carriedClick({ ...plain, ...e }, link("/rfps"), open, FROM)).toBeNull();
    expect(carriedClick(plain, link("/rfps", { target: "_blank" }), open, FROM)).toBeNull();
    expect(carriedClick(plain, link("/rfps/r-1/export/word", { download: true }), open, FROM)).toBeNull();
    expect(carriedClick(plain, link("/rfps"), closed, FROM)).toBeNull();
    expect(carriedClick(plain, link("/today?ask=c-1&askv=full"), open, FROM)).toBeNull();
  });
});
