import { describe, expect, it } from "vitest";
import { metaTalkIn } from "./voice";

describe("metaTalkIn", () => {
  it("finds an answer talking about its sources", () => {
    expect(metaTalkIn("The supplied records identify the dependencies below.")).toEqual(["The supplied records"]);
    expect(metaTalkIn("Uptime is not specified in the sources provided.")).toEqual(["is not specified in the sources"]);
    expect(metaTalkIn("Per the library, TSI encrypts data at rest.")).toEqual(["the library"]);
  });

  it("leaves words for the buyer alone", () => {
    expect(metaTalkIn("DebtNext keeps records of every placement for seven years.")).toEqual([]);
    expect(metaTalkIn("Our team sources data from the client's warehouse nightly.")).toEqual([]);
  });
});
