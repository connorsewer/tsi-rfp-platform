import { describe, expect, it } from "vitest";
import { parseChecklistForm } from "./portal-checklist-form";

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe("parseChecklistForm", () => {
  it("reads the Triage fields only: the downloadable files box, its note, and a corrected method", () => {
    const { input } = parseChecklistForm(
      form({ attested_by: "nikki.parker", downloadable_files_checked: "on", note_downloadable_files_checked: " Two files behind a login ", submission_method: "email", addenda_checked: "on" }),
    );
    expect(input.downloadable_files_checked).toBe(true);
    expect(input.notes?.downloadable_files_checked).toBe("Two files behind a login");
    expect(input.submission_method).toEqual(["email"]);
    // The later stages' checks are left out, so the last row's values carry forward.
    expect(input.addenda_checked).toBeUndefined();
    expect(input.package_complete).toBeUndefined();
    expect(parseChecklistForm(form({ attested_by: "nikki.parker" })).input.downloadable_files_checked).toBe(false);
    expect(parseChecklistForm(form({ attested_by: "nikki.parker", submission_method: "fax" })).input.submission_method).toBeNull();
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
