import { describe, expect, it } from "vitest";
import { byChange, deadLinks, relativeLinks } from "./markdown-links";

const tree = (paths: string[]) => {
  const all = new Set(paths);
  return (p: string) => all.has(p) || paths.some((f) => f.startsWith(`${p}/`));
};

describe("relative links in Markdown (D-646)", () => {
  it("finds inline links, images and reference links, and leaves out web links, anchors and app paths", () => {
    const text = [
      "See [the plan](plan.md#steps), ![shot](shots/a.png) and [`charters.md`](charters.md).",
      "Also [web](https://example.com), [mail](mailto:a@b.c), [top](#top), [page](/content).",
      "[ref]: ../DESIGN.md",
      '[spaced](<my file.md>) and [coded](a%20b.md "title")',
    ].join("\n");
    expect(relativeLinks(text)).toEqual([
      "plan.md#steps",
      "shots/a.png",
      "charters.md",
      "my file.md",
      "a%20b.md",
      "../DESIGN.md",
    ]);
  });

  it("leaves out links inside code", () => {
    const text =
      "```md\n[x](gone.md)\n```\n~~~\n[y](gone.md)\n~~~\nUse `[z](gone.md)` here.";
    expect(relativeLinks(text)).toEqual([]);
  });

  it("names a link to a file the tree does not have, from the file's own folder", () => {
    const files = [
      {
        path: "docs/ui/README.md",
        text: "[c](charters.md) [d](../DESIGN.md) [p](pages/) [gone](old.md#a) [e](a%20b.md)",
      },
      { path: "README.md", text: "[out](../outside.md)" },
    ];
    const exists = tree([
      "docs/ui/charters.md",
      "docs/DESIGN.md",
      "docs/ui/pages/x.md",
      "docs/ui/a b.md",
      "README.md",
      "docs/ui/README.md",
    ]);
    expect(deadLinks(files, exists)).toEqual([
      { file: "docs/ui/README.md", link: "old.md#a", target: "docs/ui/old.md" },
      { file: "README.md", link: "../outside.md", target: null },
    ]);
  });

  it("holds a change to the dead links in the files it edits or deletes, and only names the rest", () => {
    const dead = [
      { file: "docs/a.md", link: "b.md", target: "docs/b.md" },
      { file: "docs/c.md", link: "gone.md", target: "docs/gone.md" },
      { file: "docs/e.md", link: "x.md", target: "docs/x.md" },
    ];
    const { ours, others } = byChange(dead, ["docs/b.md", "docs/c.md"]);
    expect(ours.map((d) => d.file)).toEqual(["docs/a.md", "docs/c.md"]);
    expect(others.map((d) => d.file)).toEqual(["docs/e.md"]);
  });
});
