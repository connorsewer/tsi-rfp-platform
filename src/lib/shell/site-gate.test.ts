import { describe, expect, it } from "vitest";
import { checkSiteGate, hasSiteAccess, isReviewPath } from "./site-gate";

const basic = (user: string, pass: string) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");

describe("checkSiteGate", () => {
  it("is open when no password is configured", () => {
    expect(checkSiteGate("/today", null, undefined)).toBe("open");
    expect(checkSiteGate("/today", null, "")).toBe("open");
  });

  it("leaves only the exact healthcheck path open", () => {
    expect(checkSiteGate("/api/health", null, "s3cret")).toBe("open");
    expect(checkSiteGate("/api/health/more", null, "s3cret")).toBe("challenge");
    expect(checkSiteGate("/api/healthz", null, "s3cret")).toBe("challenge");
  });

  it("challenges a request without credentials", () => {
    expect(checkSiteGate("/today", null, "s3cret")).toBe("challenge");
    expect(checkSiteGate("/today", "Bearer x", "s3cret")).toBe("challenge");
  });

  it("accepts the right password under any username", () => {
    expect(checkSiteGate("/today", basic("nikki", "s3cret"), "s3cret")).toBe("allowed");
    expect(checkSiteGate("/today", basic("", "s3cret"), "s3cret")).toBe("allowed");
  });

  it("keeps passwords that contain a colon whole", () => {
    expect(checkSiteGate("/today", basic("nikki", "a:b"), "a:b")).toBe("allowed");
  });

  it("rejects a wrong password", () => {
    expect(checkSiteGate("/today", basic("nikki", "s3cre"), "s3cret")).toBe("challenge");
  });

  it("leaves review links open, since the token is the credential", () => {
    expect(checkSiteGate("/r/abc123", null, "s3cret")).toBe("open");
    expect(checkSiteGate("/rfps/x", null, "s3cret")).toBe("challenge");
  });
});

describe("hasSiteAccess", () => {
  it("holds for everyone when no password is configured", () => {
    expect(hasSiteAccess(null, undefined)).toBe(true);
  });

  it("needs the password whatever path the request came in on (D-046)", () => {
    expect(hasSiteAccess(null, "s3cret")).toBe(false);
    expect(hasSiteAccess(basic("x", "wrong"), "s3cret")).toBe(false);
    expect(hasSiteAccess(basic("x", "s3cret"), "s3cret")).toBe(true);
  });

  it("names review links as the only open paths", () => {
    expect(isReviewPath("/r/abc")).toBe(true);
    expect(isReviewPath("/rfps/abc")).toBe(false);
    expect(isReviewPath("/content/abc")).toBe(false);
  });
});
