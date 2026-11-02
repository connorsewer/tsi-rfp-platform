import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Rail } from "./rail";

// "Your RFPs" and "Conversations" under the places (docs/ui/pages/shell.md, Rail rows).

const nav = vi.hoisted(() => ({ pathname: "/today", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

const counts = { today: 4, rfps: 9, intake: 2, review: 0, inbox: 3, fix: 0 };
const rfps = [
  { id: "r-denver", name: "Denver Health", due: "Today", late: false, mine: true, waiting: true },
  { id: "r-sgi", name: "SGI", due: "Wed, Oct 21", late: false, mine: false, waiting: false },
];
const conversations = [
  { id: "c-1", title: "Pricing language for WV", waiting: true },
  { id: "c-2", title: "Who owns SOC 2 answers?", waiting: false },
];

const render = (props: Partial<ComponentProps<typeof Rail>> = {}) =>
  renderToStaticMarkup(createElement(Rail, { counts, actorName: "Nikki Parker", collapsed: false, density: "comfortable", rfps, conversations, ...props }));
const currents = (html: string) => [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>/g)].map((m) => /href="([^"]+)"/.exec(m[0])?.[1]);

beforeEach(() => {
  nav.pathname = "/today";
  nav.search = "";
});

describe("the rail's groups", () => {
  it("lists the person's RFPs and conversations as links in Main, with the dot's words on a dotted row", () => {
    const html = render();
    expect(html).toContain('<ul aria-label="Your RFPs"');
    expect(html).toContain('<ul aria-label="Conversations"');
    expect(html).toContain('href="/rfps/r-denver"');
    expect(html).toContain('aria-label="Denver Health, Today, something is waiting for you"');
    expect(html).toContain('aria-label="SGI, Wed, Oct 21"');
    expect(html).toContain('aria-label="Pricing language for WV, something is waiting for you"');
    expect(html.match(/data-waiting/g)).toHaveLength(2);
    // The dot is the activity blue, never a verdict hue.
    expect(html).toMatch(/data-waiting="true" class="[^"]*bg-activity/);
    expect(html.indexOf("Your RFPs")).toBeLessThan(html.indexOf("</nav>"));
  });

  it("opens a conversation in the dock on the page the person is on", () => {
    nav.pathname = "/rfps/r-sgi/plan";
    nav.search = "tab=tasks&askv=full";
    expect(render()).toContain('href="/rfps/r-sgi/plan?tab=tasks&amp;askv=full&amp;ask=c-1"');
  });

  it("shows no group at all when it has no rows: the rail is today's", () => {
    const html = render({ rfps: [], conversations: [] });
    expect(html).not.toContain("Your RFPs");
    expect(html).not.toContain("Conversations");
    expect(html).not.toContain("data-waiting");
  });

  it("shows only the places when collapsed, and both groups in the phone sheet", () => {
    const narrow = render({ collapsed: true });
    expect(narrow).not.toContain("Your RFPs");
    expect(narrow).not.toContain("Denver Health");
    expect(narrow).not.toContain("data-waiting");
    const sheet = render({ collapsed: true, inSheet: true });
    expect(sheet).toContain("Your RFPs");
    expect(sheet).toContain("Conversations");
  });

  it("has one aria-current: the RFP's row on its pages, else the RFPs place", () => {
    nav.pathname = "/rfps/r-sgi/drafting";
    expect(currents(render())).toEqual(["/rfps/r-sgi"]);
    nav.pathname = "/rfps/r-other/drafting";
    expect(currents(render())).toEqual(["/rfps"]);
    nav.pathname = "/rfps/r-sgi/drafting";
    expect(currents(render({ collapsed: true }))).toEqual(["/rfps"]);
  });

  it("scrolls between a pinned logo and footer", () => {
    const html = render();
    expect(html).toContain('<nav aria-label="Main" class="flex min-h-0 flex-1 flex-col">');
    expect(html).toMatch(/class="-mx-2 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1"/);
  });

  it("names a super admin's group for what it holds: every live RFP", () => {
    const html = render({ rfpsAll: true });
    expect(html).toContain('<ul aria-label="Live RFPs"');
    expect(html).not.toContain("Your RFPs");
  });
});
