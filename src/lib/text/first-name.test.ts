import { describe, expect, it } from "vitest";
import { firstName } from "./first-name";

describe("firstName", () => {
  it("takes the first word", () => expect(firstName("Danielle Moore")).toBe("Danielle"));
  it("prefers the nickname in parentheses", () => expect(firstName("Danielle (Dani) Moore")).toBe("Dani"));
  it("trims spacing", () => expect(firstName("  Sam  Lee ")).toBe("Sam"));
});
