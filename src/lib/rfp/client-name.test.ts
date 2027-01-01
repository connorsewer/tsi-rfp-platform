import { describe, expect, it } from "vitest";
import { clientAt, issuerNamedIn } from "./client-name";

const named = (name: string, text: string) => issuerNamedIn(name, text) !== null;

describe("issuerNamedIn", () => {
  it("finds a distinctive word of the issuer's name, not the generic ones", () => {
    expect(issuerNamedIn("Maricopa County", "Maricopa data is kept apart.")).toBe("Maricopa County");
    expect(issuerNamedIn("Maricopa County", "Each county we serve gets a dedicated team.")).toBeNull();
    expect(issuerNamedIn("QLX", "QLX accounts are reported monthly.")).toBe("QLX");
    expect(named("QLX", "the qlx team")).toBe(true);
  });

  it("reads a name made of ordinary words only with capitals in the text, however it is stored (D-659)", () => {
    for (const stored of ["the City", "the city", "THE CITY"]) {
      expect(named(stored, "The City's office gets a copy.")).toBe(true);
      expect(named(stored, "REPORTS FOR THE CITY")).toBe(true);
      expect(named(stored, "Licensed in the city where they work.")).toBe(false);
      expect(named(stored, "Our Kansas City staff answer.")).toBe(false);
      expect(named(stored, "the Cityscape project")).toBe(false);
    }
    expect(named("DEPARTMENT OF HEALTH", "The Department of Health gets a monthly report.")).toBe(true);
    expect(named("Department of Health", "Each department of health we serve")).toBe(false);
  });

  it("reads “the” and one word by that word's capital", () => {
    expect(named("the Hospital", "Each hospital gets a team.")).toBe(false);
    expect(named("the Court", "We file in court.")).toBe(false);
    expect(named("the Town", "the town where they work")).toBe(false);
    expect(named("the Hospital", "We meet the Hospital weekly.")).toBe(true);
    expect(named("The Hartford", "Hartford's callers reach one team.")).toBe(true);
  });
});

describe("clientAt", () => {
  it("changes only a leading “the”", () => {
    expect([clientAt("the City", "start"), clientAt("the City", "header")]).toEqual(["The City", "City"]);
    for (const name of ["QLX", "St. Louis", "Theodore County"]) expect([clientAt(name, "start"), clientAt(name, "header")]).toEqual([name, name]);
  });
});
