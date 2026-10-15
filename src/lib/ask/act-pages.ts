import { ASK_ONLY_PAGES, PAGE_ACTS } from "@/lib/actions/page-acts";
import { matchRoute } from "./view";

export { ASK_ONLY_PAGES, PAGE_ACTS } from "@/lib/actions/page-acts";

/** Whether `route` (a page's or a layout's "/**") holds the page at `path`, its query aside. */
export function onPage(route: string, path: string): boolean {
  const pathname = path.split(/[?#]/)[0];
  if (!route.endsWith("/**")) return matchRoute(route, pathname) !== null;
  const base = route.slice(0, -3);
  const segments = pathname.split("/").filter(Boolean);
  const depth = base.split("/").filter(Boolean).length;
  return segments.length >= depth && matchRoute(base, `/${segments.slice(0, depth).join("/")}`) !== null;
}

/** The acts of the page at `path`: its own buttons', its layouts', and those Ask alone takes there. */
export function pageActs(path: string): Set<string> {
  const out = new Set<string>();
  for (const [route, acts] of Object.entries(PAGE_ACTS)) if (onPage(route, path)) for (const a of acts) out.add(a);
  for (const [act, routes] of Object.entries(ASK_ONLY_PAGES)) if (routes.some((route) => onPage(route, path))) out.add(act);
  return out;
}
