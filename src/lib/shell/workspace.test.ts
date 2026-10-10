import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CANVAS_MIN_PX, COLUMN_PX, CONVERSATIONS_PX, THREE_FROM_PX, WORKSPACE_DOCK_PX, workspaceAt } from "./workspace";

const src = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("workspaceAt (R9)", () => {
  it("is the sheet below the roomy viewport, whatever the content width", () => {
    expect(workspaceAt(false, null)).toBe("one");
    expect(workspaceAt(false, 2000)).toBe("one");
  });

  it("starts at two before the content area is measured, as the server drew it", () => {
    expect(workspaceAt(true, null)).toBe("two");
  });

  it("is three once conversations, the column and the canvas's minimum all fit, by content width", () => {
    expect(THREE_FROM_PX).toBe(CONVERSATIONS_PX + COLUMN_PX + CANVAS_MIN_PX);
    expect(THREE_FROM_PX).toBe(1428);
    expect(workspaceAt(true, THREE_FROM_PX - 1)).toBe("two");
    expect(workspaceAt(true, THREE_FROM_PX)).toBe("three");
    // A 1,280 px viewport with the rail open leaves 1,056 content px; collapsed, 1,228.
    expect(workspaceAt(true, 1056)).toBe("two");
    expect(workspaceAt(true, 1228)).toBe("two");
  });

  it("matches the widths the shell draws", () => {
    expect(WORKSPACE_DOCK_PX).toBe(948);
    const shell = src("src/components/shell/app-shell.tsx");
    expect(shell).toContain("right-[calc(100%-948px)]");
    expect(shell).toContain("ml-[948px]");
    expect(shell).toContain("left-[948px]");
    expect(src("src/components/ask/conversations.tsx")).toContain(`w-[${CONVERSATIONS_PX}px]`);
  });
});
