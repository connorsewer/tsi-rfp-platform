import { describe, expect, it } from "vitest";
import {
  decidePush,
  docsOnly,
  parsePushLines,
  treeToStamp,
  type Push,
} from "./push-check";

const ZERO = "0".repeat(40);
const SHA = "a".repeat(40);
const push = (over: Partial<Push> = {}): Push => ({
  update: {
    localRef: "refs/heads/b",
    localSha: SHA,
    remoteRef: "refs/heads/b",
    remoteSha: "c".repeat(40),
  },
  tree: "T1",
  files: ["src/lib/a.ts"],
  ...over,
});

describe("the pre-push decision", () => {
  it("lets through the tree check:push passed on, and refuses a tree one line different", () => {
    expect(decidePush([push({ tree: "T1" })], "T1").ok).toBe(true);
    expect(decidePush([push({ tree: "T2" })], "T1").ok).toBe(false);
    expect(decidePush([push()], null)).toMatchObject({ ok: false });
  });

  it("refuses when any ref of several sends an unchecked tree", () => {
    expect(
      decidePush([push({ tree: "T1" }), push({ tree: "T2" })], "T1").ok,
    ).toBe(false);
  });

  it("lets through a delete, a tag, a push with no change and Markdown only", () => {
    expect(
      decidePush(
        [
          push({
            update: {
              localRef: "(delete)",
              localSha: ZERO,
              remoteRef: "refs/heads/b",
              remoteSha: SHA,
            },
          }),
        ],
        null,
      ).ok,
    ).toBe(true);
    expect(
      decidePush(
        [
          push({
            update: {
              localRef: "refs/tags/v1",
              localSha: SHA,
              remoteRef: "refs/tags/v1",
              remoteSha: ZERO,
            },
          }),
        ],
        null,
      ).ok,
    ).toBe(true);
    expect(decidePush([push({ files: [] })], null).ok).toBe(true);
    expect(
      decidePush([push({ files: ["docs/WORKFLOW.md", "AGENTS.md"] })], null).ok,
    ).toBe(true);
  });
});

describe("the stamp", () => {
  it("is the tree the check started on, only if nothing changed while it ran", () => {
    expect(
      treeToStamp({ tree: "T1", clean: true }, { tree: "T1", clean: true }),
    ).toBe("T1");
    expect(
      treeToStamp({ tree: "T1", clean: true }, { tree: "T2", clean: true }),
    ).toBeNull();
    expect(
      treeToStamp({ tree: "T1", clean: true }, { tree: "T1", clean: false }),
    ).toBeNull();
    expect(
      treeToStamp({ tree: "T1", clean: false }, { tree: "T1", clean: true }),
    ).toBeNull();
    expect(treeToStamp(null, { tree: "T1", clean: true })).toBeNull();
  });
});

describe("docsOnly and parsePushLines", () => {
  it("count Markdown outside the folders CI checks as docs", () => {
    expect(docsOnly(["README.md", "docs/DESIGN.md"])).toBe(true);
    expect(docsOnly(["docs/recon/a.md"])).toBe(false);
    expect(docsOnly(["docs/a.md", "package.json"])).toBe(false);
  });

  it("read what git gives the hook", () => {
    expect(
      parsePushLines(`refs/heads/b ${SHA} refs/heads/b ${ZERO}\n\n`),
    ).toEqual([
      {
        localRef: "refs/heads/b",
        localSha: SHA,
        remoteRef: "refs/heads/b",
        remoteSha: ZERO,
      },
    ]);
  });
});
