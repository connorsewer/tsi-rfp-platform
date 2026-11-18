import { Node, mergeAttributes } from "@tiptap/core";

/**
 * D-060. A citation marker in the Write editor: one pill that moves and deletes as a whole,
 * so a person cannot break a marker by editing inside it.
 *
 * Each attribute says how it reads from and writes to HTML. Without that, Tiptap writes `raw` and
 * `label` out as plain HTML attributes, and on a paste reads them back through its number guess:
 * a pill labelled "1" came back as the number 1, and ProseMirror refuses a number as a node's
 * text ("Invalid array passed to renderSpec"), which took the whole Drafting page down.
 */
export const Citation = Node.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    raw: { default: "", parseHTML: (el) => el.dataset.raw ?? "", renderHTML: (a) => ({ "data-raw": a.raw }) },
    label: { default: "", parseHTML: (el) => el.textContent ?? "", rendered: false },
  }),
  parseHTML: () => [{ tag: "span[data-citation]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "span",
    mergeAttributes(HTMLAttributes, {
      "data-citation": "",
      title: "Citation. It moves and deletes as one piece.",
      class:
        "mx-px inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-xs border border-border-strong bg-surface px-1 align-middle font-sans text-label-xs leading-none font-medium tabular-nums text-muted-foreground",
    }),
    node.attrs.label || "source",
  ],
  renderText: ({ node }) => node.attrs.raw,
});
