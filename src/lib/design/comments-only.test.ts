import { describe, expect, it } from "vitest";
import { commentLines, commentsOnly } from "./comments-only";

describe("comments only (D-617)", () => {
  it("passes a change that only cuts a comment", () => {
    expect(commentsOnly("a.ts", "// Adds one.\nexport const f = (n: number) => n + 1;\n", "export const f = (n: number) => n + 1;\n")).toEqual({ same: true });
  });

  it("passes a cut docblock and its blank line", () => {
    expect(commentsOnly("a.tsx", "/**\n * A row.\n */\n\nexport const R = () => <div>row</div>;\n", "export const R = () => <div>row</div>;\n")).toEqual({ same: true });
  });

  it("fails a change to the code", () => {
    expect(commentsOnly("a.ts", "export const f = (n: number) => n + 1;\n", "export const f = (n: number) => n + 2;\n")).toMatchObject({ same: false });
  });

  it("fails a change to JSX text, which is not a comment", () => {
    expect(commentsOnly("a.tsx", "export const R = () => <p>Save it</p>;\n", "export const R = () => <p>Save</p>;\n")).toMatchObject({ same: false });
  });

  it("fails a removed test environment pragma", () => {
    // Built from parts: vitest reads the pragma from this file's own text.
    const pragma = ["@vitest", "environment jsdom"].join("-");
    const r = commentsOnly("a.test.ts", `// ${pragma}\nexport const x = 1;\n`, "export const x = 1;\n");
    expect(r).toMatchObject({ same: false });
    expect(r.same ? "" : r.why).toContain(pragma);
  });

  it("fails a removed @ts-expect-error", () => {
    const r = commentsOnly("a.ts", "// @ts-expect-error the type is wrong upstream\nexport const x: number = \"1\";\n", "export const x: number = \"1\";\n");
    expect(r).toMatchObject({ same: false });
    expect(r.same ? "" : r.why).toContain("@ts-expect-error");
  });

  it("fails a removed eslint-disable inside a block comment", () => {
    expect(commentsOnly("a.ts", "/* eslint-disable no-console */\nconsole.log(1);\n", "console.log(1);\n")).toMatchObject({ same: false });
  });

  it("fails an added directive", () => {
    expect(commentsOnly("a.ts", "export const x = 1;\n", "// @ts-nocheck\nexport const x = 1;\n")).toMatchObject({ same: false });
  });

  it("fails a removed triple-slash reference and a removed pure mark", () => {
    expect(commentsOnly("a.ts", '/// <reference types="node" />\nexport const x = 1;\n', "export const x = 1;\n")).toMatchObject({ same: false });
    expect(commentsOnly("a.ts", "export const x = /*#__PURE__*/ f();\n", "export const x = f();\n")).toMatchObject({ same: false });
  });

  it("counts comment lines, not a regular expression or JSX text that looks like one", () => {
    expect(commentLines("a.tsx", "// one\n/* two\n three */\nconst r = /\\/\\/x/;\nexport const R = () => <p>// text {/* four */}</p>;\n")).toBe(4);
  });
});
