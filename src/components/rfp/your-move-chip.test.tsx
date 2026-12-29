import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const at = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => at.path }));
vi.mock("@/components/ui/link", () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => createElement("a", { href }, children) }));

import { YourMoveChip } from "./your-move-chip";

const move = { title: "Did this go out?", href: "/rfps/r/submission", alsoOn: "/rfps/r/export" };
const on = (path: string) => {
  at.path = path;
  return renderToStaticMarkup(createElement(YourMoveChip, { move }));
};

describe("the next-step chip (D-289, D-657)", () => {
  it("links to the act, and is words alone on a page whose own button takes it", () => {
    expect(on("/rfps/r/requirements")).toContain('href="/rfps/r/submission"');
    for (const path of ["/rfps/r/submission", "/rfps/r/export"]) {
      expect(on(path)).toContain("Did this go out?");
      expect(on(path)).not.toContain("<a");
    }
  });
});
