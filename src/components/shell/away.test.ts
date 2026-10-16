import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Away and back: the guards on the button, the toast, the polling and the panel's one region.

const read = (p: string) => readFileSync(p, "utf8");
const away = read("src/components/shell/away.tsx");
const button = read("src/components/ask/ask-button.tsx");
const shell = read("src/components/shell/app-shell.tsx");
const state = read("src/components/shell/shell-state.tsx");
const panel = read("src/components/ask/ask-panel.tsx");

describe("the working mark", () => {
  const mark = read("src/components/ask/agent-mark.tsx");

  it("is quiet, never the blue that means the next act is yours, and hidden from the accessibility tree", () => {
    expect(button).toContain('mono={working || !waiting} working={working}');
    expect(mark).toContain("aria-hidden");
    expect(mark).toContain('mono ? "fill-current" : "fill-blue-600"');
  });

  it("is the screen's one pulse only while it moves: still under reduced motion, and no data-pulse then", () => {
    expect(mark).toContain("useStill()");
    expect(mark).toContain("const moving = working && !still;");
    expect(mark).toContain('data-pulse={moving ? "" : undefined}');
  });

  it("beats the blue square: one sign per button, and the label carries no conversation words", () => {
    expect(button).toContain("data-waiting={(!working && waiting) || undefined}");
    expect(button).toContain('aria-label={working ? "Ask Signet, working" : waiting ? "Ask Signet, something is waiting for you" : "Ask Signet"}');
  });

  it("shows only while Ask isn't in front, where the panel's own working line is the pulse", () => {
    expect(away).toContain("working: running && !inFront");
  });
});

describe("a turn that ends while Ask is away", () => {
  it("says so once per turn, only for a turn this tab saw running, and not when Ask was in front", () => {
    expect(away).toMatch(/said\.current\.has\(askEnded\.turn_id\) \|\| !seen\.current\.has\(askEnded\.turn_id\)/);
    expect(away).toContain("if (front.current || !line) return;");
    expect(away).toContain("id: askEnded.turn_id");
  });

  it("uses the app's Toaster with Open as its action, and no region of its own", () => {
    expect(away).toContain('import { toast } from "sonner"');
    expect(away).toContain('action: { label: "Open"');
    expect(away).not.toMatch(/aria-live|role="status"/);
  });

  it("opens that conversation by the press, never at full size and never moving the page", () => {
    expect(shell).toContain("const openFinished = useCallback((conversation_id: string) => showAsk(undefined, conversation_id), [showAsk]);");
    const show = shell.slice(shell.indexOf("const showAsk = useCallback("), shell.indexOf("const inFront ="));
    expect(show).not.toMatch(/setAskv|router\.|location\.(assign|href =)/);
  });

  it("keeps the blue dot until that conversation is in front, not until any Ask opens", () => {
    expect(away).toContain("if (finished && inFront && conversation === finished) setFinished(null);");
    expect(shell).toContain("const blue = (!!away.finished && !inFront) || (!!waiting && !askOpen);");
  });
});

describe("the shell's reads", () => {
  it("poll on the existing timer while a turn runs, asking about the turn it watched", () => {
    expect(state).toContain("if (!state.jobs.length && !askTurn) return () => void (live = false);");
    expect(state).toContain("&turn=${encodeURIComponent(watch)}");
  });

  it("refresh the page when a job ends, never when a turn does", () => {
    expect(state).toContain("}, [state.path, state.jobs.length, router]);");
  });

  it("read again when Ask goes out of front, so the working dot shows behind Evidence too", () => {
    expect(shell).toContain("if (wasFront.current && !inFront) reloadShell();");
  });
});

describe("the panel", () => {
  it("keeps its one polite live region", () => {
    expect(panel.match(/aria-live/g)?.length).toBe(1);
  });
});
