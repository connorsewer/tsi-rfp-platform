import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { firstDock, neverCarries, nextDock, placeOf, type DockNow, type DockSeen } from "./keep-dock";

// R1: while Ask is open, moving through the app keeps it open; nothing that leaves the app carries it.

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

const EXCLUDED_PAGES = ["/r/x1", "/sign-in", "/welcome/x1"];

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
    // The pages it leaves out, by name.
    expect(pages.filter(neverCarries).sort()).toEqual(EXCLUDED_PAGES);
  });
});

type Step = string | { back: string };

/**
 * Walks the dock through URLs as the shell renders them, returning what it saw at each. `{ back }`
 * is a Back or Forward press: the shell notes it as it happens, before the router renders its URL.
 */
function walk(...steps: Step[]): DockSeen[] {
  let traversal = { n: 0, place: "" };
  const nows = steps.map((s): DockNow => {
    const u = new URL(typeof s === "string" ? s : s.back, "https://app.example");
    if (typeof s !== "string") traversal = { n: traversal.n + 1, place: placeOf(u.pathname, u.searchParams) };
    return { pathname: u.pathname, search: u.searchParams, traversal };
  });
  const seen = [firstDock(nows[0])];
  for (const now of nows.slice(1)) seen.push(nextDock(seen.at(-1)!, now));
  return seen;
}

const at = (url: string, traversal = { n: 0, place: "" }): DockNow => {
  const u = new URL(url, "https://app.example");
  return { pathname: u.pathname, search: u.searchParams, traversal };
};

describe("the dock across moves", () => {
  it("holds the conversation through a move, until the replace puts it back", () => {
    const [, landed, replaced] = walk("/today?ask=c-1&askv=full&ev=e-9", "/rfps/r-1/plan", "/rfps/r-1/plan?ask=c-1&askv=full");
    expect(landed).toMatchObject({ place: "/rfps/r-1/plan", ask: "c-1", askv: "full", carrying: true });
    expect(replaced).toMatchObject({ ask: "c-1", askv: "full", carrying: false });
  });

  it("keeps holding over renders before the replace lands, as the same object", () => {
    const seen = walk("/today?ask=c-1", "/rfps");
    expect(nextDock(seen[1], at("/rfps"))).toBe(seen[1]);
  });

  it("follows a same-page move too, as a Today queue row's own replace makes", () => {
    const [, landed] = walk("/today?ask=c-1&item=a", "/today?item=b");
    expect(landed).toMatchObject({ place: "/today?item=b", ask: "c-1", carrying: true });
  });

  it("closes on the page it's on: Esc, Cmd+J or the close control drop ask without moving", () => {
    const [, closed] = walk("/today?ask=c-1&askv=full", "/today");
    expect(closed).toMatchObject({ ask: null, askv: null, carrying: false });
    // Evidence closing alone is not a move of Ask's.
    expect(walk("/today?ask=c-1&ev=e-1", "/today?ask=c-1")[1]).toMatchObject({ ask: "c-1", carrying: false });
  });

  it("follows Back and Forward as history says: back to a page without Ask closes it", () => {
    expect(walk("/rfps?ask=c-1", { back: "/today" })[1]).toMatchObject({ ask: null, carrying: false });
    // Back to a page that had Ask open shows it.
    expect(walk("/rfps", { back: "/today?ask=c-1" })[1]).toMatchObject({ ask: "c-1", carrying: false });
    // Moves after a Back carry as usual, the first one included.
    const seen = walk("/rfps?ask=c-1", "/content", "/content?ask=c-1", { back: "/rfps?ask=c-1" }, "/today?act=a", "/today?act=a&ask=c-1", "/today?act=b");
    expect(seen[4]).toMatchObject({ ask: "c-1", carrying: true });
    expect(seen[6]).toMatchObject({ ask: "c-1", carrying: true });
    // Back that changes only Ask's own keys is history too, and the next move carries.
    expect(walk("/rfps", { back: "/rfps?ask=c-1" }, "/content")[2]).toMatchObject({ ask: "c-1", carrying: true });
  });

  it("uses each Back up once: a later link to the place it went still carries", () => {
    const seen = walk("/rfps?ask=c-1", { back: "/today?ask=c-1" }, "/content", "/content?ask=c-1", "/today");
    expect(seen[4]).toMatchObject({ place: "/today", ask: "c-1", carrying: true });
    // A Back that stays on its page is used up by the next move all the same.
    const stay = walk("/today?ask=c-1&askv=full", { back: "/today?ask=c-1" }, "/rfps", "/rfps?ask=c-1", "/today");
    expect(stay[4]).toMatchObject({ ask: "c-1", carrying: true });
  });

  it("never carries to sign-in, a file or a review link, and never opens what was closed", () => {
    for (const to of ["/sign-in", "/rfps/r-1/export/word", "/r/t-2", "/api/ask"]) expect(walk("/today?ask=c-1", to)[1]).toMatchObject({ ask: null, carrying: false });
    expect(walk("/today", "/rfps")[1]).toMatchObject({ ask: null, carrying: false });
  });

  it("leaves a destination's own conversation alone", () => {
    expect(walk("/today?ask=c-1", "/rfps/r-1?ask=c-2")[1]).toMatchObject({ ask: "c-2", carrying: false });
  });

  it("names the place without the dock's keys", () => {
    expect(placeOf("/today", new URLSearchParams("ask=c-1&item=a&askv=full"))).toBe("/today?item=a");
    expect(placeOf("/rfps", new URLSearchParams("ask=c-1"))).toBe("/rfps");
  });
});

describe("the shell's carry", () => {
  const shell = fs.readFileSync("src/components/shell/app-shell.tsx", "utf8");

  it("puts the keys back by a replace, never a push, with null state so the router hears it", () => {
    // History state carrying Next's own mark is taken for Next's own call, and useSearchParams never learns the keys are back.
    expect(shell).toMatch(/window\.history\.replaceState\(null, "", url\)/);
    expect(shell).not.toMatch(/pushState|router\.replace\(/);
  });

  it("notes Back and Forward ahead of the router, so a press is never taken for a link", () => {
    expect(shell).toMatch(/addEventListener\("popstate", [\s\S]*?\{ capture: true \}\)/);
  });

  it("hands the panel the conversation it holds, so the gap before the replace doesn't reset it", () => {
    expect(shell).toMatch(/<AskPanel[\s\S]*?conversation=\{askId\}/);
  });
});
