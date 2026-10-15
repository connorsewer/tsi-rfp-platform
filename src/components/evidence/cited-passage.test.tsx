import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RichBlocks } from "@/components/tsi/rich-text";
import { passageLeaf } from "./cited-passage";

const marked = (body: string, passage: string) => {
  const html = renderToStaticMarkup(createElement(RichBlocks, { text: body, leaf: passageLeaf(passage) }));
  return [...html.matchAll(/<mark[^>]*>([^<]*)<\/mark>/g)].map((m) => m[1]).join("|");
};

describe("the cited passage marks in the source", () => {
  it("marks a sentence split by bold words", () => {
    expect(marked("Intro line here. We hold **SOC 2 Type II** attestation each year. Other text follows.", "We hold SOC 2 Type II attestation each year.")).toBe("We hold|SOC 2 Type II|attestation each year.");
  });

  it("marks list items the passage kept their markers for", () => {
    expect(marked("Steps:\n\n- Any actual or suspected incident is reported immediately.\n- The team investigates the incident.", "- Any actual or suspected incident is reported immediately.\n- The team investigates the incident.")).toBe("Any actual or suspected incident is reported immediately.|The team investigates the incident.");
  });

  it("still marks a sentence inside a longer plain run, and nothing outside it", () => {
    expect(marked("First sentence stays plain. The cited sentence is right here. Last one stays plain too.", "The cited sentence is right here.")).toBe("The cited sentence is right here.");
  });

  it("keeps the mark to whole words when the passage window cuts the last one", () => {
    expect(marked("- Methods include hardware tokens for admins and OTP-based MFA for employees.", "Methods include hardware tokens for admins and OTP-base…")).toBe("Methods include hardware tokens for admins and");
  });
});
