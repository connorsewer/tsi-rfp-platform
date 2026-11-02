import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { ZoneProvider } from "@/components/shell/zone";
import { LinkBox } from "./link-box";

// D-359: a moment shows its year only when it is not this year, so these words are read on a fixed clock.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const said = (props: Parameters<typeof LinkBox>[0]) =>
  renderToStaticMarkup(
    <ZoneProvider zone="America/Chicago" team="America/Chicago">
      <LinkBox {...props} />
    </ZoneProvider>,
  )
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&rsquo;|’/g, "'");

describe("the link box's expiry line", () => {
  it("names the timezone, and an expert's link stays open for everything else sent to them", () => {
    const text = said({
      path: "/r/abc",
      expiresAt: "2026-10-30T08:34:00.000Z",
      who: "Dana",
      desk: true,
    });
    expect(text).toContain(
      "It works until Oct 30, 3:34 AM Central time. Anything else you ask Dana about, on any RFP, goes on the same link, and the end date moves later each time.",
    );
    expect(text).not.toContain("once they answer");
  });

  it("says only when a one-off link stops, with its timezone", () => {
    const text = said({
      path: "/r/abc",
      expiresAt: "2026-12-01T15:00:00.000Z",
    });
    expect(text).toContain("It works until Dec 1, 9:00 AM Central time.");
    expect(text).not.toContain("once they answer");
  });
});
