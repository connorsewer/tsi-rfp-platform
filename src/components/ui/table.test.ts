import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Table, TableBody, TableRow, TableRowHead } from "./table";

const row = (stack: boolean, head: Parameters<typeof TableRowHead>[0]) =>
  renderToStaticMarkup(h(Table, { stack }, h(TableBody, null, h(TableRow, null, h(TableRowHead, head, "Setting")))));

describe("TableRowHead in a stacked table", () => {
  it("is the row's lead when it names no place, so a phone row never drops its name", () => {
    const html = row(true, {});
    expect(html).toContain('data-stack="lead"');
    expect(html).not.toMatch(/<th[^>]*max-sm:hidden/);
  });

  it("keeps the place it names", () => {
    expect(row(true, { stack: "meta" })).toContain('data-stack="meta"');
  });

  it("outside a stacked table carries no phone place", () => {
    expect(row(false, {})).not.toContain("data-stack");
  });
});
