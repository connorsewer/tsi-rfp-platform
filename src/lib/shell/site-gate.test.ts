import { describe, expect, it } from "vitest";
import { checkSiteGate } from "./site-gate";

const basic = (user: string, pass: string) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");

describe("checkSiteGate", () => {
  it("is open when no password is configured", () => {
    expect(checkSiteGate("/today", null, undefined)).toBe("open");
    expect(checkSiteGate("/today", null, "")).toBe("open");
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
