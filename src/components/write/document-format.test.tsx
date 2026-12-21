import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HIT_Y } from "@/components/ui/hit-area";
import { TEMPLATE_FORMAT } from "@/lib/export/format/format";
import { DocumentFormatChoice } from "./document-format";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));

const arial12 = { ...TEMPLATE_FORMAT, font: "Arial" as const, size_pt: 12 };
const html = (unsure: boolean) =>
  renderToStaticMarkup(
    <DocumentFormatChoice
      rfpId="r-1"
      format={arial12}
      fromRfp={{
        passages: [
          {
            passage_id: "p-1",
            text: "Use Arial, 12 point or larger.",
            where: "RFP.pdf, page 4",
          },
        ],
        unsure,
      }}
    />,
  );

describe("the line Signet's format shows (D-575 PR C)", () => {
  it("says where the format came from, and whether the RFP leaves it open", () => {
    expect(html(false).replace(/<[^>]+>/g, "")).toContain(
      "Signet set this from the RFP: Arial, at least 12 pt. Show the passage",
    );
    expect(html(true).replace(/<[^>]+>/g, "")).toContain(
      "The RFP names more than one. Check this.",
    );
  });

  it("makes Show the passage 44 px tall to a touch through its ::after, so the muted line keeps its height", () => {
    const button = (
      html(false).match(/<button[^>]*>Show the passage<\/button>/)?.[0] ?? ""
    ).replace(/&#x27;/g, "'");
    for (const c of HIT_Y.split(" ")) expect(button).toContain(c);
    expect(button).not.toMatch(/pointer-coarse:(p|py|h|min-h)-/);
  });

  it("shows no line when a person set the format", () => {
    expect(
      renderToStaticMarkup(
        <DocumentFormatChoice rfpId="r-1" format={arial12} fromRfp={null} />,
      ),
    ).not.toContain("Signet set this");
  });
});
