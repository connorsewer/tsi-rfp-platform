import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WhoCan } from "@/components/shell/who-can";
import { RecordFrame } from "./record-frame";

const OUTCOME = { action: "app/rfps/[rfp_id]/submission/actions.ts submitOutcome", act: "record outcomes" };
const DEBRIEF = { action: "app/rfps/[rfp_id]/submission/debrief/actions.ts submitDebrief", act: "record the debrief" };

// createElement wants `children` in props when the component requires it; the frame takes them as arguments.
const Frame = RecordFrame as React.FC<{ closed: boolean; children?: React.ReactNode }>;
const frame = (closed: boolean, ...lines: React.ReactElement[]) => createElement(Frame, { closed }, ...lines);
const inFrame = (closed: boolean, ...lines: React.ReactElement[]) => renderToStaticMarkup(frame(closed, ...lines));

describe("the closed-RFP record frame (design audit B8)", () => {
  it("drops the who-can sentence on a closed RFP and keeps a line of state", () => {
    expect(inFrame(true, createElement(WhoCan, OUTCOME))).toBe("");
    expect(inFrame(true, createElement(WhoCan, { ...OUTCOME, lead: "No outcome yet." }))).toContain(">No outcome yet.</p>");
    expect(inFrame(false, createElement(WhoCan, OUTCOME))).toContain("Only writers and super admins can record outcomes.");
  });

  it("lets Debrief lift the frame, so a viewer on a closed RFP still reads who can change the record", () => {
    const html = inFrame(true, frame(false, createElement(WhoCan, OUTCOME), createElement(WhoCan, DEBRIEF)));
    expect(html).toContain("Only writers and super admins can record outcomes.");
    expect(html).toContain("can record the debrief.");
    const page = readFileSync("src/app/rfps/[rfp_id]/submission/debrief/page.tsx", "utf8");
    expect(page).toContain("<RecordFrame closed={false}>");
  });
});
