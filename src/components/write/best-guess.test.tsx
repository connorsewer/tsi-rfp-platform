import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BestGuessBlock } from "./best-guess";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

const guess = { change_id: "c-1", base_version: 0, stale: false, base_text: "", words: "TSI would notify Cedar Plains within [To confirm: hours] of finding it.", blanks: [] };

describe("BestGuessBlock", () => {
  // D-522: the Document page shows a waiting guess on its row, where no answer page holds the write acts.
  it("renders on a page with no answer acts, and offers Keep", () => {
    const html = renderToStaticMarkup(
      <BestGuessBlock rfpId="r-1" requirementId="q-1" guess={guess} me="Nikki Parker" cost={null} canWrite decide={async () => ({ ok: true, message: "" })} write={async () => ({ ok: false as const })} />,
    );
    expect(html).toContain("Keep");
    expect(html).toContain("Records as Nikki Parker");
  });
});
