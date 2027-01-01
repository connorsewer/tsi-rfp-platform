import { describe, expect, it } from "vitest";
import { splitClientLines } from "./client-lines";

const NAMES = ["Saskatchewan Government Insurance", "SGI"];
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

  it("keeps a general sentence that uses the short name's ordinary words, and leaves out the one that names the client (D-659)", () => {
    const entry = "We report every month. Our agents are licensed in the city where they work. We record every call.";
    const names = ["City of Northfield", "the City"];
    const general = entry.replace("month", "week");
    expect(splitClientLines(entry, general, names)).toEqual({ kind: "general" });
    expect(splitClientLines(entry, `${general} The City's office gets a copy.`, names)).toEqual({ kind: "split", text: general, out: 1, client: "the City" });
  });
});
