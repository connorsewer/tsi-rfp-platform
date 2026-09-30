import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { extracted_fields, rfp_opportunities } from "@/lib/domain/schema";
import { confirmField } from "./confirm";
import { firstUrlIn, submissionMethodsIn } from "./submission-method";

describe("submissionMethodsIn (D-151)", () => {
  it("maps the package's words to the methods, and leaves unclear words empty", () => {
    expect(submissionMethodsIn("Submit through the Bonfire portal at https://tsi.bonfirehub.ca")).toEqual(["portal"]);
    expect(submissionMethodsIn("Email one PDF to procurement@city.ca")).toEqual(["email"]);
    expect(submissionMethodsIn("One original and three copies in a sealed envelope, plus a USB drive")).toEqual(["hard_copy", "usb"]);
    expect(submissionMethodsIn("hard_copy")).toEqual(["hard_copy"]);
    expect(submissionMethodsIn('["email","portal"]')).toEqual(["email", "portal"]);
    expect(submissionMethodsIn("Submit electronically")).toEqual([]);
    expect(submissionMethodsIn("")).toEqual([]);
  });

  it("finds the first link, for the portal the Triage checks start from", () => {
    expect(firstUrlIn("Upload to https://sasktenders.ca/content/public/Search.aspx.")).toBe("https://sasktenders.ca/content/public/Search.aspx");
    expect(firstUrlIn("Via www.merx.com")).toBe("https://www.merx.com");
    expect(firstUrlIn("By email")).toBeNull();
  });

  it("a confirmed submission method lands on the RFP", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I" }).returning().get();
    const f = db.insert(extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "submission_method", extracted_value: "Email", confidence: 0.5, status: "ambiguous" }).returning().get();
    const r = confirmField(db, { extracted_field_id: f.extracted_field_id, human_value: "By email to the buyer", confirmed_by: "nikki.parker" });
    expect(r.applied_column).toBe("submission_method");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.submission_method).toEqual(["email"]);
  });
});
