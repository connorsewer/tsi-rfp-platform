import { describe, expect, it } from "vitest";
import { fieldLinkTarget, imageDependent, parseLibraryDocXml, readLinks, withLinkTarget, type LibraryDocRecord } from "./library-doc";

// M13: the importer's leftovers. Each case goes through parseLibraryDocXml like the real file does.

const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (inner: string, props = "") => `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ""}${inner}</w:tc>`;
const row = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`;
const table = (...rows: string[]) => `<w:tbl>${rows.join("")}</w:tbl>`;
const restart = `<w:vMerge w:val="restart"/>`;
const cont = `<w:vMerge/>`;
const image = (id: string) => `<w:p><w:r><w:drawing><a:blip r:embed="${id}"/></w:drawing></w:r></w:p>`;

function doc(...body: string[]): string {
  const meta = table(row(cell(p("Question Id")), cell(p("q1"))), row(cell(p("Status")), cell(p("ACTIVE"))));
  return `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${p("Describe it.", "Question")}${meta}${p("Response", "AnswerHeader")}${body.join("")}</w:body></w:document>`;
}

async function one(xml: string, links?: Map<string, string>): Promise<LibraryDocRecord> {
  const out: LibraryDocRecord[] = [];
  for await (const r of parseLibraryDocXml(xml, undefined, links)) out.push(r);
  expect(out).toHaveLength(1);
  return out[0];
}

describe("vertically merged cells", () => {
  it("repeats a short merged value on each row it spans", async () => {
    const rec = await one(
      doc(
        table(
          row(cell(p("Region")), cell(p("Site")), cell(p("Staff"))),
          row(cell(p("East"), restart), cell(p("Fort Washington")), cell(p("400"))),
          row(cell(p(""), cont), cell(p("Norcross")), cell(p("120"))),
          row(cell(p(""), cont), cell(p("Chandler")), cell(p("80"))),
        ),
      ),
    );
    expect(rec.answer).toBe("Region | Site | Staff\nEast | Fort Washington | 400\nEast | Norcross | 120\nEast | Chandler | 80");
  });

  it("reads a long merged value as (as above), and finds the column past a merged-across cell", async () => {
    const long = "Monitored around the clock by the security operations team, with alerts routed to the on-call engineer and the incident lead inside fifteen minutes.";
    expect(long.length).toBeGreaterThan(120);
    const rec = await one(
      doc(
        table(
          row(cell(p("Control"), `<w:gridSpan w:val="2"/>`), cell(p(long), restart)),
          row(cell(p("Logging")), cell(p("Yes")), cell(p(""), cont)),
        ),
      ),
    );
    expect(rec.answer).toBe(`Control |  | ${long}\nLogging | Yes | (as above)`);
  });

  it("leaves a continuing cell blank in the metadata rows", async () => {
    const xml =
      `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${p("Describe it.", "Question")}` +
      table(row(cell(p("Question Id")), cell(p("q9"), restart)), row(cell(p("Status")), cell(p(""), cont))) +
      `</w:body></w:document>`;
    const rec = await one(xml);
    expect(rec.question_id).toBe("q9");
    expect(rec.metadata["Status"]).toBe("");
  });
});

describe("nested tables", () => {
  it("reads each inner row as one line of the outer cell", async () => {
    const innerTable = table(row(cell(p("Auto")), cell(p("$1M"))), row(cell(p("Umbrella")), cell(p("")), cell(p("$5M"))));
    const rec = await one(doc(table(row(cell(p("Coverage")), cell(p("Limits:") + innerTable)))));
    expect(rec.answer).toBe("Coverage | Limits: Auto, $1M; Umbrella, $5M");
  });

  it("flattens a table two levels down the same way", async () => {
    const deepest = table(row(cell(p("A")), cell(p("B"))));
    const middle = table(row(cell(p("Left")), cell(deepest)));
    const rec = await one(doc(table(row(cell(p("Outer")), cell(middle)))));
    expect(rec.answer).toBe("Outer | Left, A, B");
  });
});

describe("link targets", () => {
  const links = readLinks(
    `<Relationships>` +
      `<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://www.tsico.com/privacy" TargetMode="External"/>` +
      `<Relationship Id="rId6" Type=".../hyperlink" Target="mailto:security@tsico.com" TargetMode="External"/>` +
      `<Relationship Id="rId7" Type=".../hyperlink" TargetMode="External" Target="https://www.tsico.com/"/>` +
      `<Relationship Id="rId8" Type=".../image" Target="media/image1.png"/>` +
      `</Relationships>`,
  );
  const link = (attrs: string, text: string) => `<w:hyperlink ${attrs}><w:r><w:t>${text}</w:t></w:r></w:hyperlink>`;
  const para = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

  it("reads only external targets from the relationships part", () => {
    expect([...links.keys()]).toEqual(["rId5", "rId6", "rId7"]);
  });

  it("puts a relationship link's target after its text, and skips internal anchors", async () => {
    const rec = await one(
      doc(
        para(run("Read our "), link(`r:id="rId5"`, "privacy notice"), run(" online.")),
        para(link(`w:anchor="_Toc1"`, "Section 2")),
        para(link(`r:id="rId7"`, "www.tsico.com")),
      ),
      links,
    );
    expect(rec.answer).toBe("Read our privacy notice (https://www.tsico.com/privacy) online.\nSection 2\nwww.tsico.com");
  });

  it("keeps a mail link's address only when it differs from the text", async () => {
    const rec = await one(doc(para(link(`r:id="rId6"`, "security@tsico.com")), para(link(`r:id="rId6"`, "help@tsico.com")), para(link(`r:id="rId6"`, "email Security"))), links);
    expect(rec.answer).toBe("security@tsico.com\nhelp@tsico.com (security@tsico.com)\nemail Security (security@tsico.com)");
  });

  it("reads HYPERLINK field codes and never shows the instruction", async () => {
    const field = (instr: string, text: string) =>
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instr}</w:instrText></w:r>` +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(text)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    const rec = await one(
      doc(
        para(run("See "), field(` HYPERLINK "https://status.tsico.com" \\o "Status" `, "our status page"), run(".")),
        para(field(` HYPERLINK \\l "_Toc2" `, "Back to top")),
        para(`<w:fldSimple w:instr=" HYPERLINK &quot;https://www.tsico.com/soc2&quot; "><w:r><w:t>SOC 2 summary</w:t></w:r></w:fldSimple>`),
        para(field(` PAGE `, "3")),
      ),
    );
    expect(rec.answer).toBe("See our status page (https://status.tsico.com).\nBack to top\nSOC 2 summary (https://www.tsico.com/soc2)\n3");
    expect(rec.answer).not.toMatch(/HYPERLINK|PAGE|_Toc/);
  });

  it("reads field targets and link text the plain way", () => {
    expect(fieldLinkTarget(` HYPERLINK "https://a.example" \\t "_blank" `)).toBe("https://a.example");
    expect(fieldLinkTarget(` HYPERLINK \\l "_Ref1" `)).toBeUndefined();
    expect(fieldLinkTarget(` REF _Ref1 \\h `)).toBeUndefined();
    expect(withLinkTarget("", "https://a.example")).toBe("");
    expect(withLinkTarget("https://a.example", "https://a.example/")).toBe("https://a.example");
    expect(withLinkTarget("site ", "https://a.example")).toBe("site (https://a.example) ");
  });
});

describe("answers that need their pictures", () => {
  it("flags an answer that is mostly a picture, or points at one", async () => {
    const short = await one(doc(p("Our org chart:"), image("rId9")));
    expect(short.answer).toBe("Our org chart:\n[image 1]");
    expect(short.image_dependent).toBe(true);

    const long = "TSI runs a documented change process. Every change is ticketed, peer reviewed, tested in staging and approved by the change board before release.";
    const pointed = await one(doc(p(`${long} The process is shown below.`), image("rId9")));
    expect(pointed.image_dependent).toBe(true);

    const standsAlone = await one(doc(p(long), image("rId9")));
    expect(standsAlone.image_dependent).toBe(false);

    const noPicture = await one(doc(p("See below.")));
    expect(noPicture.image_dependent).toBe(false);
  });

  it("reads the pointers without minding case", () => {
    const words = "x".repeat(130);
    for (const hint of ["See the image", "diagram below", "a Screenshot of it", "As shown", "the following chart", "The Following Table"]) {
      expect(imageDependent(`${words} ${hint}.`, 1)).toBe(true);
    }
    expect(imageDependent(`${words} [image 1] [image 2]`, 2)).toBe(false);
    expect(imageDependent("[image 1]", 1)).toBe(true);
  });
});
