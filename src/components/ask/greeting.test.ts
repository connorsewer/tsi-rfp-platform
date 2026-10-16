import { describe, expect, it } from "vitest";
import { greetingFor } from "./ask-panel";

// D-228: the empty state's greeting, from the first name and the hour in the app's time zone.
describe("Signet's greeting", () => {
  const zone = "America/Chicago";
  it("greets by first name and the time of day where the app keeps time", () => {
    expect(greetingFor("Connor Laughlin", zone, new Date("2026-10-16T14:00:00Z"))).toBe("Good morning, Connor");
    expect(greetingFor("Connor Laughlin", zone, new Date("2026-10-16T19:30:00Z"))).toBe("Good afternoon, Connor");
    expect(greetingFor("Connor Laughlin", zone, new Date("2026-10-16T00:45:00Z"))).toBe("Good evening, Connor");
  });

  it("draws nothing without a name", () => {
    expect(greetingFor(undefined, zone, new Date())).toBeNull();
    expect(greetingFor("  ", zone, new Date())).toBeNull();
  });
});
