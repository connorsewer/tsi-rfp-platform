import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PolicyProvider } from "@/components/policy/policy-provider";
import { clientPolicy } from "@/lib/policy/client-values";
import Link from "./link";

// D-636: with the team switch off, a link to a hidden page is not drawn, wherever it was written.

const draw = (href: string, team: boolean) => {
  const values = clientPolicy();
  return renderToStaticMarkup(
    <PolicyProvider values={{ ...values, team_features: { ...values.team_features, value: team } }}>
      <Link href={href}>Open it</Link>
    </PolicyProvider>,
  );
};

describe("a link with the team switch off", () => {
  it("to a hidden page or place is not drawn", () => {
    for (const href of ["/rfps/r1/decision", "/rfps/r1/review?view=packets", "/rfps/r1/qa#asked", "/insights"]) expect(draw(href, false), href).toBe("");
  });

  it("to a bid step, a shown page, a review link or a file under a hidden page is drawn", () => {
    for (const href of ["/rfps/r1/plan", "/rfps/r1/submission", "/rfps/r1/drafting", "/r/abc123", "/rfps/r1/decision/summary/file", "/insights/export"]) expect(draw(href, false), href).toContain(`href="${href}"`);
  });

  it("is always drawn with the switch on", () => {
    expect(draw("/rfps/r1/decision", true)).toContain('href="/rfps/r1/decision"');
  });
});
