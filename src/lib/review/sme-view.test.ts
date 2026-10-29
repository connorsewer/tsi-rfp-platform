import { describe, expect, it } from "vitest";
import { inFilter, isOpen, isOverdue, type SmeRow } from "./sme-view";

const now = new Date("2026-09-26T12:00:00.000Z");
const row = (over: Partial<SmeRow>): SmeRow => ({
  id: "q", subject: "s", body: "b", status: "awaiting_response", domain: "information_security", due_at: "2026-09-29T00:00:00.000Z", created_at: "",
  requirement_id: null, requirement_label: null, response_item_id: null, response_version: null, person: null, candidates: null, alternate: null, routing: "primary", dispatch: null, link: { on: false, has: false }, answer: null, ...over,
});

describe("Expert question filters", () => {
  it("reads an open question past its due time as overdue before the sweep marks it", () => {
    const late = row({ due_at: "2026-09-25T00:00:00.000Z" });
    expect(isOverdue(late, now)).toBe(true);
    expect(inFilter(late, "overdue", now)).toBe(true);
    expect(inFilter(late, "waiting", now)).toBe(false);
  });

  it("never calls a question late or waiting once its RFP's deadline has gone by (D-332)", () => {
    const late = row({ due_at: "2026-09-25T00:00:00.000Z" });
    const swept = row({ status: "overdue", due_at: "2026-09-25T00:00:00.000Z" });
    for (const q of [late, swept, row({})]) {
      expect(isOverdue(q, now, false)).toBe(false);
      expect(inFilter(q, "overdue", now, false)).toBe(false);
      expect(inFilter(q, "waiting", now, false)).toBe(false);
      expect(inFilter(q, "all", now, false)).toBe(true);
    }
  });

  it("never calls an answered question overdue, and doesn't count it as open", () => {
    const done = row({ status: "answered", due_at: "2026-09-25T00:00:00.000Z", answer: { text: "yes", at: null, by: null, note: null } });
    expect(isOverdue(done, now)).toBe(false);
    expect(inFilter(done, "answered", now)).toBe(true);
    expect(isOpen(done)).toBe(false);
  });

  it("puts a question waiting for dispatch approval under Needs approval only", () => {
    const pending = row({ status: "pending_dispatch_approval", due_at: null });
    expect(inFilter(pending, "approval", now)).toBe(true);
    expect(inFilter(pending, "waiting", now)).toBe(false);
    expect(inFilter(pending, "all", now)).toBe(true);
  });
});
