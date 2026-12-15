import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AskButton, AskLaunchProvider } from "@/components/ask/ask-button";
import type { ShellState } from "@/lib/shell/state";
import { useAskAway } from "./away";
import { ShellStateProvider } from "./shell-state";

// Away and back: the Ask button's signs, when the working dot shows, and the shell's wiring around them.

vi.mock("next/navigation", () => ({ usePathname: () => "/today", useRouter: () => ({ refresh: () => {} }) }));

const button = (working: boolean, waiting: boolean) =>
  renderToStaticMarkup(
    <AskLaunchProvider value={{ open: false, toggle: () => {}, working, waiting }}>
      <AskButton />
    </AskLaunchProvider>,
  );

describe("the Ask button's sign", () => {
  it("is the one-colour mark at rest, hidden from the accessibility tree, with the plain label", () => {
    const html = button(false, false);
    expect(html).toContain('aria-label="Ask Signet"');
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(html).not.toContain("fill-blue-600");
    expect(html).not.toMatch(/data-(working|waiting)/);
  });

  it("turns full colour, the blue that means the next act is the person's, while something waits", () => {
    const html = button(false, true);
    expect(html).toContain('aria-label="Ask Signet, something is waiting for you"');
    expect(html).toContain("fill-blue-600");
    expect(html).toContain('data-waiting="true"');
  });

  it("is quiet while a turn works, never blue, and working beats waiting: one sign per button", () => {
    for (const waiting of [false, true]) {
      const html = button(true, waiting);
      expect(html).toContain('aria-label="Ask Signet, working"');
      expect(html).not.toContain("fill-blue-600");
      expect(html).toContain('data-working="true"');
      expect(html).not.toContain("data-waiting");
    }
  });

  it("holds still until the browser says motion is allowed: no pulse is drawn from the server", () => {
    expect(button(true, false)).not.toContain("data-pulse");
  });
});

describe("the working dot", () => {
  const running = { conversation_id: "c-1", turn_id: "t-1", title: "Pricing" };
  const working = (askRunning: typeof running | null, inFront: boolean) => {
    const Probe = () => String(useAskAway({ inFront, conversation: null, open: () => {} }).working);
    const state = { path: "/today", jobs: [], askRunning, askEnded: null } as unknown as ShellState;
    return renderToStaticMarkup(
      <ShellStateProvider initial={state}>
        <Probe />
      </ShellStateProvider>,
    );
  };

  it("shows while a turn of the person's runs and Ask isn't in front, where the panel's own working line is the pulse", () => {
    expect(working(running, false)).toBe("true");
    expect(working(running, true)).toBe("false");
    expect(working(null, false)).toBe("false");
  });
});

// The rest is wiring inside effects and the shell's one large component, with no seam a test can call yet.
const read = (p: string) => readFileSync(p, "utf8");
const away = read("src/components/shell/away.tsx");
const shell = read("src/components/shell/app-shell.tsx");
const state = read("src/components/shell/shell-state.tsx");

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
    expect(state).toContain("const polling = state.jobs.length > 0 || askTurn !== null;");
    expect(state).toContain("&turn=${encodeURIComponent(watch)}");
  });

  it("refresh the page when a job ends, never when a turn does", () => {
    expect(state).toContain("}, [state.path, state.jobs.length, router]);");
  });

  it("read again when Ask goes out of front, so the working dot shows behind Evidence too", () => {
    expect(shell).toContain("if (wasFront.current && !inFront) reloadShell();");
  });
});
