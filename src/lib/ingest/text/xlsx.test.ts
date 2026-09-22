import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeXlsxFixture } from "../__fixtures__/make";
import { extractXlsxText, questionnaireLayoutForFile } from "./xlsx";

const fixturePath = path.join(__dirname, "..", "__fixtures__", "sample-xlsx.xlsx");

describe("xlsx text and layout", () => {
  beforeAll(async () => {
    await makeXlsxFixture(fixturePath);
  });
  afterAll(() => {
    fs.rmSync(fixturePath, { force: true });
  });

  it("chunks carry 'sheet row N' locators", async () => {
    const { chunks } = await extractXlsxText(fixturePath);
    expect(chunks).toHaveLength(4); // header + 3 data rows
    expect(chunks[0].locator_value).toBe("Questionnaire row 1");
    expect(chunks[1].locator_value).toBe("Questionnaire row 2");
    expect(chunks[1].text).toContain("B: Describe your security program.");
  });

  it("finds the question and answer columns on a fixture with a filled question column and an empty answer column", async () => {
    const layouts = await questionnaireLayoutForFile(fixturePath);
    const sheet = layouts.find((l) => l.sheet === "Questionnaire");
    expect(sheet).toBeDefined();
    expect(sheet!.question_column_letter).toBe("B");
    expect(sheet!.answer_column_letter).toBe("C");
    expect(sheet!.row_count).toBe(3);
  });
});
