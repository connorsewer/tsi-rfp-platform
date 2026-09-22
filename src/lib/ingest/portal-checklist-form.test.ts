import { describe, expect, it } from "vitest";
import { PORTAL_CHECK_LABELS, parseChecklistForm } from "./portal-checklist-form";

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe("parseChecklistForm", () => {
  it("reads an absent checkbox as false and a present one as true", () => {
    const { input } = parseChecklistForm(form({ attested_by: "nikki.parker", addenda_checked: "on", package_complete: "on" }));
    expect(input.addenda_checked).toBe(true);
    expect(input.package_complete).toBe(true);
    expect(input.q_and_a_checked).toBe(false);
    for (const [key] of PORTAL_CHECK_LABELS) {
      expect(typeof input[key]).toBe("boolean");
    }
  });

  it("splits textareas into trimmed, non-empty lines", () => {
    const { input } = parseChecklistForm(
      form({ attested_by: "nikki.parker", known_gaps: "  addendum 2 not posted \n\n  pricing tab blank  \n", access_blockers: "\n \n" }),
    );
    expect(input.known_gaps).toEqual(["addendum 2 not posted", "pricing tab blank"]);
    expect(input.access_blockers).toEqual([]);
  });

  it("returns an error string when nobody is named, and null when someone is", () => {
    expect(parseChecklistForm(form({ attested_by: "   " })).error).toBe("Say who is attesting this package.");
    const named = parseChecklistForm(form({ attested_by: " nikki.parker " }));
    expect(named.error).toBeNull();
    expect(named.attested_by).toBe("nikki.parker");
  });

  it("keeps empty portal fields null rather than empty strings", () => {
    const { input } = parseChecklistForm(form({ attested_by: "nikki.parker", portal_name: " ", portal_url: "https://sasktenders.ca" }));
    expect(input.portal_name).toBeNull();
    expect(input.portal_url).toBe("https://sasktenders.ca");
  });
});
