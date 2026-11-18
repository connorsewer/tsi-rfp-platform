import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DELETE_LINE, HELD_LINE, metaLine } from "./conversations";

// D-188: Conversations, the list History opens.

const src = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("Conversations", () => {
  it("names a row's day and up to two RFPs", () => {
    expect(metaLine({ updated_at: "2026-10-09T15:00:00.000Z", rfps: [] }, "America/Chicago")).toBe("Oct 9");
    expect(metaLine({ updated_at: "2026-10-09T15:00:00.000Z", rfps: ["Harbor", "Riverbend", "SGI", "FAU"] }, "America/Chicago")).toBe("Oct 9 · Harbor, Riverbend and 2 more");
  });

  it("says what a delete keeps, and why one waits, in the menu rather than as a disabled item", () => {
    expect(DELETE_LINE).toBe("Delete this conversation? Its words go and cannot be brought back; what it changed stays on Activity.");
    expect(HELD_LINE.card).toBe("Its card on Needs you is still waiting: decide it first.");
    const s = src("src/components/ask/conversations.tsx");
    expect(s).toMatch(/c\.held \? <p[^>]*>\{HELD_LINE\[c\.held\]\}<\/p> : <DropdownMenuItem variant="destructive"/);
  });

  it("adds no live region, no tablist and no disabled control; the views are one Segmented", () => {
    const s = src("src/components/ask/conversations.tsx");
    expect(s).not.toMatch(/aria-live|role="status"|role="tablist"|role="tab"|\sdisabled(=|\s*\/?>)/);
    expect(s.match(/<Segmented /g)).toHaveLength(1);
  });

  it("replaces the History dropdown, and opens by g c in the panel, never ⌘⇧O", () => {
    const panel = src("src/components/ask/ask-panel.tsx");
    expect(panel).toMatch(/<Conversations\b/);
    expect(panel).not.toMatch(/Your conversations<\/DropdownMenuLabel>/);
    expect(panel).toMatch(/keys: "g c", moves: true, label: "Your conversations"/);
    expect(panel).not.toMatch(/mod\+shift\+o/i);
  });
});
