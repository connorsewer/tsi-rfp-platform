import { describe, expect, it, vi } from "vitest";
import { plainError } from "./plain-error";

describe("plainError", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("names the AI when nothing else is named, and the service when one is", () => {
    const down = new Error("fetch failed");
    expect(plainError(down)).toBe("The AI service could not be reached, so nothing was run. Try again in a minute.");
    expect(plainError(down, "The CRM")).toBe("The CRM could not be reached, so nothing was run. Try again in a minute.");
    expect(plainError(new Error("request timed out"), "The CRM")).toBe("The CRM took too long to answer, so nothing was saved. Try again.");
  });

  it("passes the app's own wording through", () => {
    expect(plainError(new Error("That RFP is closed."), "The CRM")).toBe("That RFP is closed.");
  });
});
