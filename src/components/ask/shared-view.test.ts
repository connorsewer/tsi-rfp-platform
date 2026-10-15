import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHARED_LINE, shareLink } from "./conversations";
import { NO_LONGER_SHARED } from "./use-ask";

// D-190: a teammate's shared conversation, read only, and Share on the owner's row.

const read = (p: string) => readFileSync(p, "utf8");
const panel = read("src/components/ask/ask-panel.tsx");
const turnView = read("src/components/ask/turn-view.tsx");
const useAsk = read("src/components/ask/use-ask.ts");
const list = read("src/components/ask/conversations.tsx");

describe("a teammate's shared conversation", () => {
  it("has no composer: its place says whose it is and offers a conversation of the reader's own", () => {
    expect(panel).toContain("{ask.shared ? (\n            <SharedFooter by={ask.shared.by}");
    const footer = panel.slice(panel.indexOf("function SharedFooter"), panel.indexOf("function Missing"));
    expect(footer).toContain("Shared by {by} · read only");
    expect(footer).toContain("Start your own");
    expect(footer).not.toMatch(/aria-live|role="status"|disabled/);
  });

  it("acts on nothing: no choice, Edit, Ask again, Keep going, Retry, Continue or Undo, and a waiting card names who it waits on", () => {
    expect(turnView).toContain("const can = mine && latest && idle;");
    expect(turnView).toContain("latest={mine && latest}");
    expect(turnView).toContain("readOnly={!mine}");
    expect(turnView).toContain("const edits = !readOnly && !failed && latest && idle;");
    expect(turnView).toContain("const again = !readOnly && !failed && idle");
    expect(turnView).toContain("{sharedBy ? <SharedEnding turn={turn} by={sharedBy} /> : <Ending");
    const ending = turnView.slice(turnView.indexOf("function SharedEnding"), turnView.indexOf("function Ending"));
    expect(ending).toContain("Waiting on {by}.");
    expect(ending).not.toMatch(/<Button|actions\./);
  });

  it("is never followed while its owner's turn runs, and says so once it's unshared", () => {
    expect(useAsk).toContain('if (snap.link !== "reconnecting" || snap.shared) return;');
    expect(NO_LONGER_SHARED).toBe("This conversation is no longer shared.");
    expect(useAsk).toContain("...(s.shared ? { turns: [], sources: {}, earlier: false, shared: null, missing: NO_LONGER_SHARED }");
  });

  it("keeps the panel's one polite live region", () => {
    expect(panel.match(/aria-live/g)?.length).toBe(1);
  });
});

describe("Share on the owner's row", () => {
  it("copies a link to Today, which any reader may open and which never moves on arrival, never the page the sharer is on", () => {
    expect(shareLink("c-1", "https://app.example")).toBe("https://app.example/today?ask=c-1");
    expect(SHARED_LINE).toBe("Link copied. Teammates who open it see this conversation as you saw it, read only.");
  });

  it("is Share, then Copy link and Stop sharing once shared, with the row's Shared mark spoken as a word, as Pinned is", () => {
    expect(list).toContain('<DropdownMenuItem onClick={share}>{c.shared_at ? "Copy link" : "Share"}</DropdownMenuItem>');
    expect(list).toContain("{c.shared_at && <DropdownMenuItem");
    expect(list).toContain(">Stop sharing</DropdownMenuItem>");
    expect(list).toContain('<span className="sr-only">Shared</span>');
  });
});
