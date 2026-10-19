import { describe, expect, it } from "vitest";
import { entryDates, sourceTags } from "./entry-dates";

const responsive = { origin: "responsive_export", created_at: "2026-09-24T10:00:00Z", last_reviewed_at: "2026-05-02", approver_id: null, metadata: { created_date: "2021-03-04", responsive_updated: "2025-11-20" } };

const NONE = { last: null, sent: 0 };

describe("entryDates (D-257)", () => {
  it("takes Responsive's Created and Last Updated, and the review date as stored", () => {
    expect(entryDates(responsive, [], { last: "2026-10-02", sent: 1 })).toEqual({
      used: "2026-10-02", usedInResponsive: false, created: "2021-03-04", added: null, reviewed: "2026-05-02", reviewedInResponsive: true, updated: "2025-11-20",
    });
  });

  it("says a use or review date is Responsive's until Signet sends a bid or decides its trust", () => {
    expect(entryDates(responsive, [], { last: "2026-07-13", sent: 0 }).usedInResponsive).toBe(true);
    expect(entryDates({ ...responsive, approver_id: "person-1" }, [], { last: null, sent: 0 })).toMatchObject({ reviewedInResponsive: false, usedInResponsive: false });
    expect(entryDates({ ...responsive, origin: "app" }, [], { last: "2026-07-13", sent: 0 })).toMatchObject({ reviewedInResponsive: false, usedInResponsive: false });
  });

  it("an edit in Signet after Responsive's date is the last update; the import's saved starting row is not", () => {
    const versions = [
      { version: 1, via: "import", created_at: "2026-10-10T09:00:00Z" },
      { version: 2, via: "app", created_at: "2026-10-10T09:00:00Z" },
    ];
    expect(entryDates(responsive, versions, NONE).updated).toBe("2026-10-10T09:00:00Z");
    expect(entryDates(responsive, versions.slice(0, 1), NONE).updated).toBe("2025-11-20");
  });

  it("an imported entry without a Created date says when Signet took it in, never as its creation", () => {
    const d = entryDates({ origin: "library_doc", created_at: "2026-09-24T10:00:00Z", last_reviewed_at: null, approver_id: null, metadata: {} }, [], NONE);
    expect(d.created).toBeNull();
    expect(d.added).toBe("2026-09-24T10:00:00Z");
    expect(d.updated).toBeNull();
  });

  it("an entry written or uploaded in Signet was created the day it was added", () => {
    const written = entryDates({ origin: "app", created_at: "2026-10-01T12:00:00Z", last_reviewed_at: null, approver_id: null, metadata: {} }, [{ version: 1, via: "app", created_at: "2026-10-01T12:00:00Z" }], NONE);
    expect(written).toMatchObject({ created: "2026-10-01T12:00:00Z", added: null, updated: "2026-10-01T12:00:00Z" });
    const uploaded = entryDates({ origin: "document_library", created_at: "2026-10-03T12:00:00Z", last_reviewed_at: null, approver_id: null, metadata: { uploaded: true } }, [], NONE);
    expect(uploaded).toMatchObject({ created: "2026-10-03T12:00:00Z", added: null });
  });
});

describe("sourceTags", () => {
  it("lists Responsive's tags and collection once, whether they came as tags, library tags or collection", () => {
    expect(sourceTags({ tags: "mfa;security", library_tags: "mfa;security\nSource: CarMax" })).toEqual(["mfa", "security", "Source: CarMax"]);
    expect(sourceTags({ collections: "Company Info", tags: "Company Info;Address" })).toEqual(["Company Info", "Address"]);
    expect(sourceTags({ tags: ["Security", "security"] })).toEqual(["Security"]);
    expect(sourceTags(null)).toEqual([]);
  });
});
