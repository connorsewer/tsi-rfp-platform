import { describe, expect, it } from "vitest";
import { clientNamedIn, splitClientLines } from "./client-lines";

const NAMES = { full: ["Saskatchewan Government Insurance"], short: "SGI" };
const ENTRY = "TSI answers every call within 30 seconds. Our agents are trained for twelve weeks before taking calls.\nCalls are recorded and kept for seven years.";

describe("splitClientLines (D-226 step 3)", () => {
  it("says an answer that names no client is general", () => {
    expect(splitClientLines(ENTRY, ENTRY.replace("thirty", "twenty"), NAMES)).toEqual({ kind: "general" });
  });

  it("leaves out a sentence naming the client that the entry has no counterpart for, and keeps the general change", () => {
    const answer = "TSI answers every call within 20 seconds. Our agents are trained for twelve weeks before taking calls. SGI's callers reach a dedicated team.\nCalls are recorded and kept for seven years.";
    expect(splitClientLines(ENTRY, answer, NAMES)).toEqual({
      kind: "split",
      out: 1,
      client: "SGI",
      text: "TSI answers every call within 20 seconds. Our agents are trained for twelve weeks before taking calls.\nCalls are recorded and kept for seven years.",
    });
  });

  it("puts back the entry's sentence where the answer reworded it for the client", () => {
    const answer = "TSI answers every call within 20 seconds. Our agents are trained for twelve weeks before taking Saskatchewan Government Insurance calls.\nCalls are recorded and kept for seven years.";
    const r = splitClientLines(ENTRY, answer, NAMES);
    expect(r).toMatchObject({ kind: "split", out: 1, client: "Saskatchewan Government Insurance" });
    expect(r.kind === "split" && r.text).toBe(ENTRY.replace("30", "20"));
  });

  it("puts an entry sentence back once, however many client lines reworded it", () => {
    const answer =
      "TSI answers every call within 20 seconds. Our agents are trained for twelve weeks before taking SGI calls. Our SGI agents are trained for twelve weeks before taking calls.\nCalls are recorded and kept for seven years. A new line on quality.";
    const r = splitClientLines(ENTRY, answer, NAMES);
    expect(r.kind === "split" && r.text.match(/trained for twelve weeks/g)).toHaveLength(1);
  });

  it("holds an answer whose only change names the client, and one written for the client throughout", () => {
    expect(splitClientLines(ENTRY, `${ENTRY} SGI's callers reach a dedicated team.`, NAMES)).toEqual({ kind: "held", client: "SGI" });
    const throughout = "SGI's callers are answered within 20 seconds. SGI agents train for twelve weeks.\nSGI calls are recorded and kept for seven years.";
    expect(splitClientLines(ENTRY, throughout, NAMES)).toEqual({ kind: "held", client: "SGI" });
  });

  it("drops a bullet line that only named the client", () => {
    const entry = "We provide:\n- Inbound calls\n- Outbound letters";
    const answer = "We provide:\n- Inbound calls in English and French\n- Outbound letters\n- A dedicated SGI account team";
    expect(splitClientLines(entry, answer, NAMES)).toMatchObject({ kind: "split", text: "We provide:\n- Inbound calls in English and French\n- Outbound letters" });
  });

  describe("the short name as a person stored it (D-415)", () => {
    const city = { full: ["City of Corvallis"], short: "the City" };
    it("matches \"the City\" by its capital, never a city in general", () => {
      expect(clientNamedIn(city, "The City will receive a monthly report.")).toBe("the City");
      expect(clientNamedIn(city, "Reports go to the City's finance office.")).toBe("the City");
      expect(clientNamedIn(city, "TSI serves every city and county it bids for.")).toBeNull();
      expect(clientNamedIn(city, "Cityscape dashboards show each account.")).toBeNull();
      // Another place's City is not the client, nor is City at the start of a sentence without "the".
      expect(clientNamedIn(city, "TSI also serves Kansas City and Salt Lake City.")).toBeNull();
      expect(clientNamedIn(city, "City staff can read every report.")).toBeNull();
      expect(splitClientLines(ENTRY, `${ENTRY} TSI serves city and county clients alike.`, city)).toEqual({ kind: "general" });
    });
    it("matches an all-capital short name in any case, as a whole word", () => {
      const fau = { full: ["Florida Atlantic University"], short: "FAU" };
      expect(clientNamedIn(fau, "FAU students call the help line.")).toBe("FAU");
      expect(clientNamedIn(fau, "Fau students call the help line.")).toBe("FAU");
      expect(clientNamedIn(fau, "A faux pas is avoided.")).toBeNull();
    });
    it("matches \"St. Louis\" with its stop, and not Louis alone", () => {
      const stl = { full: ["City of St. Louis"], short: "St. Louis" };
      expect(clientNamedIn({ full: [], short: stl.short }, "St. Louis residents receive letters.")).toBe("St. Louis");
      expect(clientNamedIn({ full: [], short: stl.short }, "Louis leads the team.")).toBeNull();
      expect(clientNamedIn({ full: [], short: stl.short }, "st. louis residents")).toBeNull();
    });
    it("leaves a distinctive word in any case to the issuer's full name", () => {
      const maricopa = { full: ["Maricopa County"], short: "Maricopa County" };
      expect(clientNamedIn(maricopa, "MARICOPA residents call the help line.")).toBe("Maricopa County");
    });
    it("still matches the full name in any case", () => {
      expect(clientNamedIn(city, "Our work for the city of corvallis began in 2019.")).toBe("City of Corvallis");
    });
  });
});
