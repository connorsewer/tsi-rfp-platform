import { describe, expect, it } from "vitest";
import { formFields, otherFieldsOfOneQuestion } from "./form-fields";

const ASK = "1\t* Please identify one individual to be the lead decision-maker for your company's RFP response.";

describe("the fields of one form question", () => {
  it("gives each row's field and the question they share (PECO's contact rows)", () => {
    const f = formFields([
      { id: "a", text: `${ASK}\tRFP Primary Contact Person-Contact Information` },
      { id: "b", text: `${ASK}\tPosition Title-Contact Information` },
      { id: "c", text: "2\tPlease give your head office address.\tAddress-Company Information" },
      { id: "d", text: "Describe your background check process." },
    ]);
    expect(f.get("b")).toEqual({ field: "Position Title-Contact Information", question: ASK.replace("\t", " ") });
    expect(f.has("a")).toBe(true);
    // A question with one field, and a row with no cells, read as they are.
    expect(f.has("c")).toBe(false);
    expect(f.has("d")).toBe(false);
  });

  it("leaves rows alone that repeat the same field: those are the same question listed twice", () => {
    const f = formFields([
      { id: "a", text: `${ASK}\tPosition Title` },
      { id: "b", text: `${ASK}\tPosition Title` },
    ]);
    expect(f.size).toBe(0);
  });

  it("tells two fields of one question apart from the same question, and from other questions", () => {
    expect(otherFieldsOfOneQuestion(`${ASK}\tPosition Title`, `${ASK}\tPhone Number`)).toBe(true);
    expect(otherFieldsOfOneQuestion(`${ASK}\tPosition Title`, `${ASK}\tPosition Title`)).toBe(false);
    expect(otherFieldsOfOneQuestion("Describe your process.", "Describe your process, please.")).toBe(false);
    expect(otherFieldsOfOneQuestion(`${ASK}\tPosition Title`, "2\tAnother question.\tPosition Title")).toBe(false);
  });

  it("leaves a category column and an empty first cell alone: there the last cell is the question itself", () => {
    expect(otherFieldsOfOneQuestion("Security\tDescribe how data is encrypted.", "Security\tExplain your encryption at rest.")).toBe(false);
    expect(otherFieldsOfOneQuestion("\tDescribe how data is encrypted.", "\tExplain your encryption at rest.")).toBe(false);
    expect(formFields([{ id: "a", text: "Security\tDescribe how data is encrypted." }, { id: "b", text: "Security\tExplain your encryption at rest." }]).size).toBe(0);
  });
});
