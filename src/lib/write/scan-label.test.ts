import { describe, expect, it } from "vitest";
import { scanLabel } from "./scan-label";

describe("scanLabel (audit W-06)", () => {
  it.each([
    ["The application/solution/service supports multi-factor authentication for all users", "Supports multi-factor authentication for all users"],
    ["The application/solution/service leverages a role-based access control model", "Leverages a role-based access control model"],
    ["The proponent must host their data in Canada.", "Host their data in Canada."],
    ["The proponent must be licensed for debt collection in all jurisdictions", "Be licensed for debt collection in all jurisdictions"],
    ["Describe how your company ensures that all collection activities are courteous", "Ensures that all collection activities are courteous"],
    ["Describe your company's ability to provide detailed and summary collection reports", "Provide detailed and summary collection reports"],
    ["Ability to locate and collect on accounts referred to you by SGI", "Locate and collect on accounts referred to you by SGI"],
    ["Please list your offices and headcount by office", "List your offices and headcount by office"],
  ])("%s", (text, label) => expect(scanLabel(text)).toBe(label));

  it("leaves distinctive openers and possessives alone", () => {
    expect(scanLabel("Privacy by Design: Demonstrate compliance with the seven principles")).toBe("Privacy by Design: Demonstrate compliance with the seven principles");
    expect(scanLabel("The roles and responsibilities of the proponent")).toBe("The roles and responsibilities of the proponent");
    expect(scanLabel("The proponent's approach to staffing")).toBe("The proponent's approach to staffing");
  });

  it("never strips a short question down to a fragment", () => {
    expect(scanLabel("The vendor must comply.")).toBe("Must comply.");
  });
});
