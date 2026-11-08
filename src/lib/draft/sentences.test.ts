import { describe, expect, it } from "vitest";
import { answerSentences, bestPassage, contentWords, isNewText, bracketMarkers, citedPassages } from "./sentences";

describe("answerSentences", () => {
  it("D-424: never reads a heading as a sentence to check", () => {
    expect(answerSentences("# Internal Performance Metrics and Account Resolution\n\nTSI monitors collector availability every day.")).toEqual(["TSI monitors collector availability every day."]);
  });

  it("splits prose, drops marks, markers, lead-ins and fragments", () => {
    const text = "**Security.** TSI encrypts data at rest with AES-256 [3f8071a7-a975-4bef-9b85-c64766a8e723].\n• Access is granted by role on least privilege.\nOur approach:\nYes.";
    expect(answerSentences(text)).toEqual(["TSI encrypts data at rest with AES-256.", "Access is granted by role on least privilege."]);
  });

  it("keeps figures inside a sentence together", () => {
    expect(answerSentences("TSI employs more than 10,000 people in 3.5 countries worldwide today.")).toHaveLength(1);
  });
});

describe("bestPassage", () => {
  const source =
    "Company history. TSI was founded in 1970 in San Rafael. " + "Filler about culture and values. ".repeat(40) + "Encryption. All client data is encrypted at rest using AES-256 keys held in an HSM.";

  it("finds the window that matches a sentence deep in a long source", () => {
    const p = bestPassage("Client data is encrypted at rest with AES-256.", source);
    expect(p.text).toContain("AES-256");
    // The judge reads a window past the first 900 characters, not the start of the source.
    expect(p.start).toBeGreaterThan(400);
    expect(p.overlap).toBeGreaterThan(0.7);
  });

  it("reports no overlap when nothing matches, which marks new text", () => {
    const p = bestPassage("We guarantee a 40% lift in recovery rates.", "Access is granted by role.");
    expect(p.overlap).toBe(0);
    expect(isNewText(p.overlap)).toBe(true);
  });

  it("ignores words that carry no claim", () => {
    expect(contentWords("The TSI team will be there for the client")).toEqual(["team", "there", "client"]);
  });
});

describe("bracketMarkers", () => {
  const a = "9d4bc1b3-dbb6-4856-bb5b-b9a5b42df36d";
  const b = "a80f7864-60c7-4ab9-b25d-77436a55adf0";
  it("turns ids cited in parentheses into bracket markers", () => {
    expect(bracketMarkers(`It holds a licence (${a}). And more (${a}; ${b}).`)).toBe(`It holds a licence [${a}]. And more [${a}; ${b}].`);
  });
  it("leaves brackets and ordinary parentheses alone", () => {
    expect(bracketMarkers(`Yes [${a}] (see Schedule A).`)).toBe(`Yes [${a}] (see Schedule A).`);
  });
});

describe("citedPassages (citation hover)", () => {
  it("finds the passage of each source that backs the sentences citing it", () => {
    const a = "11111111-1111-4111-8111-111111111111";
    const b = "22222222-2222-4222-8222-222222222222";
    const md = `TSI encrypts data at rest with AES-256 keys. [${a}] Staff finish privacy training every year [${b}].`;
    const sources = new Map([
      [a, "Our history goes back decades. All stored data is encrypted at rest using AES-256 keys held in a managed vault. Offices are in Regina."],
      [b, "Every employee completes privacy training each year, tracked in the learning system."],
    ]);
    const p = citedPassages(md, sources, 120);
    expect(p.get(a)).toContain("encrypted at rest using AES-256");
    expect(p.get(b)).toMatch(/privacy training/);
  });
});
