import { describe, expect, it } from "vitest";
import { termsPlace } from "./read-scope";

const free = { gated: false, personWorked: false };
const row = (kind: string, text: string, second_read_kind: string | null = null) => ({ kind, requirement_text: text, second_read_kind });

describe("termsPlace: a terms file keeps what TSI must act on", () => {
  it("sets aside contract clauses and definitions TSI does not answer", () => {
    expect(termsPlace(row("boilerplate", "This Agreement is governed by the laws of the Commonwealth of Pennsylvania."), free)).toBe("set_aside");
    expect(termsPlace(row("boilerplate", '"Work" means the services described in Exhibit A.'), free)).toBe("set_aside");
    expect(termsPlace(row("furniture", "Page 4 of 31"), free)).toBe("set_aside");
  });

  it("keeps questions, instructions and headings as read", () => {
    expect(termsPlace(row("question", "Describe your insurance coverage."), free)).toBe("keep");
    expect(termsPlace(row("instruction", "Return the signed Exhibit P with the bid."), free)).toBe("keep");
    expect(termsPlace(row("heading", "Article 12 Insurance"), free)).toBe("keep");
  });

  it("sends a duty on the bidder to review, never sets it aside", () => {
    expect(termsPlace(row("boilerplate", "Contractor shall carry $5M cyber insurance.", "instruction"), free)).toBe("review");
    expect(termsPlace(row("boilerplate", "The Contractor agrees to indemnify the Company."), free)).toBe("review");
  });

  it("keeps a row either read called a question", () => {
    expect(termsPlace(row("boilerplate", "Background on the program.", "question"), free)).toBe("keep");
  });

  it("never moves a row with a gate or a person's work", () => {
    const clause = row("boilerplate", "Bidder holds a licence in Pennsylvania.");
    expect(termsPlace(clause, { gated: true, personWorked: false })).toBe("keep");
    expect(termsPlace(clause, { gated: false, personWorked: true })).toBe("keep");
  });
});
