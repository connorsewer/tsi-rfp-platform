import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConversationHead } from "./ask-panel";
import type { ConversationRow } from "./use-ask";

// The finish pass on Ask's panel.

const read = (p: string) => readFileSync(p, "utf8");
const panel = read("src/components/ask/ask-panel.tsx");
const button = read("src/components/ask/ask-button.tsx");

const row = (over: Partial<ConversationRow> = {}): ConversationRow => ({ conversation_id: "c-1", title: "Where does SGI stand?", scope: "rfp", rfp_id: "r-1", marked_at: null, updated_at: "2026-10-10T00:00:00Z", pinned_at: null, shared_at: null, rfp_name: "SGI RFP 26-26", ...over });
const head = (c: ConversationRow | null, pageRfp: string | null) => renderToStaticMarkup(createElement(ConversationHead, { conversation: c, pageRfp }));

describe("Ask's finish pass", () => {
  it("sets the empty headline in Geist at title size: Literata marks buyer words only (DESIGN.md Ask, Type)", () => {
    const start = panel.indexOf("function Empty(");
    const empty = panel.slice(start, panel.indexOf("\nfunction ", start + 1));
    expect(empty).toContain('<p className="text-title font-semibold text-balance">');
    expect(empty).not.toContain("font-reading");
  });

  it("shows one ⌘J hint, the top bar's, whether Ask is open or closed", () => {
    expect(panel).not.toContain("<KbdHint");
    expect(button.match(/<KbdHint>⌘J<\/KbdHint>/g)?.length).toBe(1);
  });

  it("keeps the narrow sheet at its height however long the conversation: the sheet's own h-auto for its bottom side would otherwise win", () => {
    const shell = read("src/components/shell/app-shell.tsx");
    expect(shell).toContain('full ? "data-[side=bottom]:h-dvh" : "data-[side=bottom]:h-[70dvh]"');
  });

  it("opened as a sheet, Ask takes focus on itself, not on its first header control", () => {
    const shell = read("src/components/shell/app-shell.tsx");
    expect(shell).toContain(`initialFocus={() => (shown === "ask" ? (document.querySelector<HTMLElement>('aside[aria-label="Ask"]') ?? true) : true)}`);
  });

  it("heads a conversation filed under the page's own RFP with its title and no mark", () => {
    const html = head(row(), "r-1");
    expect(html).toContain('title="Where does SGI stand?"');
    expect(html).not.toContain("data-mark");
  });

  it("marks a pinned, shared conversation as its row does, and names its RFP in plain words when the page is elsewhere", () => {
    const html = head(row({ pinned_at: "x", shared_at: "y" }), null);
    expect(html).toContain('data-mark="pinned"');
    expect(html).toContain('<span class="sr-only">Pinned</span>');
    expect(html).toContain('data-mark="shared"');
    expect(html).toContain('<span class="sr-only">Shared</span>');
    expect(html).toContain('data-mark="rfp"');
    expect(html).toContain("SGI RFP 26-26");
    expect(html).not.toMatch(/<a |<button/);
  });

  it("heads a new conversation as Signet (D-228), with no title tooltip", () => {
    const html = head(null, null);
    expect(html).toContain(">Signet</h2>");
    expect(html).not.toContain("title=");
  });

  it("holds Add to Insights' place empty until the app knows which it is, and draws nothing where it can't be added", () => {
    const table = read("src/components/ask/blocks/table-block.tsx");
    const add = table.slice(table.indexOf("function AddToInsights"), table.indexOf("export function TableBlockView"));
    expect(add).toContain("if (!insights.on || table === false) return null;");
    expect(add).toContain('if (table === undefined) return <span aria-hidden data-held className="size-6 shrink-0 self-center" />;');
    expect(add).toContain("setTable(added ? (added[call] ?? null) : false)");
  });
});
