import { renderToStaticMarkup } from "react-dom/server";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { describe, expect, it, vi } from "vitest";
import type { DocumentAnswer, DocumentSection } from "@/lib/write/document";
import { DocumentView } from "./document-view";
import { NeedsList } from "./needs-list";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/rfps/r-1/drafting/document", useSearchParams: () => new URLSearchParams() }));

const answer = (id: string, file: string, drafted: boolean): DocumentAnswer => ({
  kind: "answer",
  requirement_id: id,
  file,
  label: id,
  question: `Question ${id}.`,
  answer_only: false,
  owner_name: null,
  mine: false,
  status: drafted ? "drafted" : null,
  declined: null,
  held: null,
  held_words: false,
  held_list: false,
  lead_in: [],
  about: [],
  expert: null,
  item: drafted ? { response_item_id: `ri-${id}`, version: 1, text: `Answer ${id}.`, sourceSet: null, passages: {}, notes: [] } : null,
});

// One section, Approach: a drafted and an undrafted question from the main file, two undrafted from the spreadsheet.
const approach: DocumentSection = {
  requirement_id: "h-approach",
  label: "3.2",
  title: "Approach",
  print: "contents",
  review: null,
  blocks: [answer("a", "main", true), answer("b", "main", false), answer("c", "sheet", false), answer("d", "sheet", false)],
  total: 4,
  drafted: 1,
  mine: false,
};
const files = [
  { id: "main", name: "Main RFP.docx", questions: 2 },
  { id: "sheet", name: "Questionnaire.xlsx", questions: 2 },
];

const page = (search: string) =>
  text(
    renderToStaticMarkup(
      <NuqsTestingAdapter searchParams={search}>
        <DocumentView
          rfpId="r-1"
          sections={[approach]}
          files={files}
          template="TSI"
          canWrite
          draftCost={null}
          mineFirst={false}
          brief={null}
          draftAll={{ remaining: 3, cost: null, running: false, run: async () => ({ ok: true, message: "" }) }}
        />
      </NuqsTestingAdapter>,
    ),
  );

/** The markup's words, without React's text separators or tags. */
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("DocumentView, one file at a time (D-590)", () => {
  it("shows only the chosen file's questions, while the section's hand-off and the page-wide acts count the whole RFP and say so", () => {
    const sheet = page("?file=sheet");
    expect(sheet).toContain("Question c.");
    expect(sheet).not.toContain("Question a.");
    // Marking Approach ready marks all of it: three of its answers are left to draft, not the spreadsheet's two.
    expect(sheet).toContain("3 answers to draft before it is ready");
    expect(sheet).toContain("Draft all 3 in the RFP");
    expect(sheet).toContain("File: Questionnaire.xlsx");
  });

  it("reads as before under All files", () => {
    const all = page("");
    expect(all).toContain("Question a.");
    expect(all).toContain("Question c.");
    expect(all).toContain("3 answers to draft before it is ready");
    expect(all).not.toContain("in the RFP");
    expect(all).not.toContain("in all files");
  });
});

describe("NeedsList", () => {
  it("names only the keys that work on the open answer", () => {
    const keys = (canWrite: boolean, mark: "to_read" | "proposed_change") =>
      text(renderToStaticMarkup(<NeedsList sections={[approach]} order={["a", "b"]} focusId="a" focus={<p>Card</p>} markOf={() => mark} running={false} canWrite={canWrite} hrefOf={(id) => id} />)).match(/Keys:.*/)![0].trim();
    expect(keys(true, "to_read")).toBe("Keys: J next · K back · A approve · E edit.");
    expect(keys(true, "proposed_change")).toBe("Keys: J next · K back.");
    expect(keys(false, "to_read")).toBe("Keys: J next · K back.");
  });
});
