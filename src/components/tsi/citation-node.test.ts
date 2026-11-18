import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { DOMSerializer, type Schema, type TagParseRule } from "@tiptap/pm/model";
import { Citation } from "./citation-node";
import { EditorPictureBox, figureNode } from "@/components/exhibits/editor-pictures";

/** Just enough of a DOM for ProseMirror's renderSpec and a parse rule, so the test runs without a browser. */
class FakeEl {
  readonly attributes = new Map<string, string>();
  readonly children: Array<FakeEl | string> = [];
  constructor(readonly tagName: string) {}
  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  appendChild(child: FakeEl | { text: string }) {
    this.children.push(child instanceof FakeEl ? child : child.text);
  }
  get dataset(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.attributes) if (k.startsWith("data-")) out[k.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] = v;
    return out;
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
}
const fakeDoc = { createElement: (tag: string) => new FakeEl(tag), createTextNode: (text: string) => ({ text }) } as unknown as Document;

/** Draws a node as the editor does, then reads the drawing back as a paste does. */
function copyAndPaste(schema: Schema, type: string, attrs: Record<string, unknown>) {
  const node = schema.nodes[type].create(attrs);
  const { dom } = DOMSerializer.renderSpec(fakeDoc, schema.nodes[type].spec.toDOM!(node));
  const rule = schema.nodes[type].spec.parseDOM![0] as TagParseRule;
  const read = rule.getAttrs ? rule.getAttrs(dom as unknown as HTMLElement) : {};
  return schema.nodes[type].create(read || {});
}

describe("a citation pill survives a copy and paste", () => {
  const schema = getSchema([StarterKit, Citation]);

  it("keeps a number label as text, so the editor can draw it again", () => {
    const pasted = copyAndPaste(schema, "citation", { raw: "[[cite:abc]]", label: "1" });
    expect(pasted.attrs).toEqual({ raw: "[[cite:abc]]", label: "1" });
    // The New Jersey Drafting crash: ProseMirror threw "Invalid array passed to renderSpec" here.
    expect(() => DOMSerializer.renderSpec(fakeDoc, schema.nodes.citation.spec.toDOM!(pasted))).not.toThrow();
  });

  it("writes the marker once, as data-raw, and the label only as the pill's text", () => {
    const node = schema.nodes.citation.create({ raw: "[[cite:abc]]", label: "2, 3" });
    const { dom } = DOMSerializer.renderSpec(fakeDoc, schema.nodes.citation.spec.toDOM!(node));
    const el = dom as unknown as FakeEl;
    expect([...el.attributes.keys()].sort()).toEqual(["class", "data-citation", "data-raw", "title"]);
    expect(el.textContent).toBe("2, 3");
  });
});

describe("a picture survives a copy and paste", () => {
  const box = new EditorPictureBox("rfp-1", {}, null);
  const schema = getSchema([StarterKit, figureNode(box)]);

  it("keeps an id made of digits as text", () => {
    const pasted = copyAndPaste(schema, "figure", { id: "123" });
    expect(pasted.attrs).toEqual({ id: "123" });
  });

  it("reads the id from data-figure only, not from a pasted id attribute", () => {
    const el = new FakeEl("div");
    el.setAttribute("data-figure", "ex-1");
    el.setAttribute("id", "7");
    const rule = schema.nodes.figure.spec.parseDOM![0] as TagParseRule;
    expect(rule.getAttrs!(el as unknown as HTMLElement)).toEqual({ id: "ex-1" });
  });
});
