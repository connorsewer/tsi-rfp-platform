import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCROLLED_BY_CODE, scrollByCode } from "./scroll-by-code";

/** Just what scrollByCode touches of an element. */
function pane() {
  const attrs = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  const el = {
    setAttribute: (name: string) => attrs.add(name),
    removeAttribute: (name: string) => attrs.delete(name),
    addEventListener: (type: string, fn: () => void) => listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
    removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
  };
  return {
    el: el as unknown as HTMLElement,
    marked: () => attrs.has(SCROLLED_BY_CODE),
    scrollEnd: () => [...(listeners.get("scrollend") ?? [])].forEach((fn) => fn()),
    waiting: () => listeners.get("scrollend")?.size ?? 0,
  };
}

describe("scrollByCode", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("marks the pane while its scroll runs and unmarks it when the scroll ends", () => {
    const p = pane();
    const run = vi.fn();
    scrollByCode(p.el, run);
    expect(run).toHaveBeenCalledOnce();
    expect(p.marked()).toBe(true);
    p.scrollEnd();
    expect(p.marked()).toBe(false);
    expect(p.waiting()).toBe(0);
  });

  it("unmarks after 1.5 s when no scrollend comes", () => {
    const p = pane();
    scrollByCode(p.el, () => {});
    vi.advanceTimersByTime(1_499);
    expect(p.marked()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(p.marked()).toBe(false);
  });

  it("keeps the mark for a second scroll started before the first one's time ran out", () => {
    const p = pane();
    scrollByCode(p.el, () => {});
    vi.advanceTimersByTime(1_300);
    scrollByCode(p.el, () => {});
    // The first call's 1.5 s passes while the second scroll still runs.
    vi.advanceTimersByTime(400);
    expect(p.marked()).toBe(true);
    expect(p.waiting()).toBe(1);
    p.scrollEnd();
    expect(p.marked()).toBe(false);
  });

  it("runs the scroll alone when there is no pane", () => {
    const run = vi.fn();
    scrollByCode(null, run);
    expect(run).toHaveBeenCalledOnce();
  });
});
