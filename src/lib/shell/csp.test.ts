import { describe, expect, it } from "vitest";
import { cspHeaderName, cspMode, cspPolicy, newNonce } from "./csp";

describe("page script policy (D-105)", () => {
  it("reports by default, enforces only when asked, and can be turned off", () => {
    expect(cspMode(undefined)).toBe("report");
    expect(cspMode("enforce")).toBe("enforce");
    expect(cspMode("off")).toBe("off");
    expect(cspHeaderName("report")).toBe("Content-Security-Policy-Report-Only");
    expect(cspHeaderName("off")).toBeNull();
  });

  it("allows only this page's nonce and what it loads", () => {
    const n = newNonce();
    expect(n).not.toBe(newNonce());
    const p = cspPolicy(n, false);
    expect(p).toContain(`script-src 'self' 'nonce-${n}' 'strict-dynamic'`);
    expect(p).not.toContain("unsafe-eval");
    expect(p).toContain("frame-ancestors 'none'");
    expect(cspPolicy(n, true)).toContain("'unsafe-eval'");
  });
});
