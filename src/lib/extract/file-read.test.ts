import { describe, expect, it } from "vitest";
import { GenerateError } from "@/lib/ai-gateway/gateway";
import { inHalves } from "./file-read";
import type { PassageRow } from "./passage-read";

const p = (id: string) => ({ passage_id: id }) as unknown as PassageRow;
const broke = new GenerateError("run-x", "error", "no answer within 180 seconds", "openai");
const ids = (part: PassageRow[]) => part.map((x) => x.passage_id).join("");

describe("inHalves", () => {
  it("splits a failed part once into ordered halves, never splits a half or a one-passage part, and rethrows anything else (D-633)", async () => {
    const asked: string[] = [];
    const lost: string[] = [];
    const last = await inHalves(
      [[p("a"), p("b"), p("c")], [p("d")]],
      (part) => lost.push(part.map((x) => x.passage_id).join("")),
      async (part) => {
        const ids = part.map((x) => x.passage_id).join("");
        asked.push(ids);
        if (ids !== "ab") throw broke;
      },
    );
    expect(asked).toEqual(["abc", "ab", "c", "d"]);
    expect(lost).toEqual(["c", "d"]);
    expect(last).toBe(broke);
    await expect(inHalves([[p("a")]], () => undefined, async () => Promise.reject(new Error("other")))).rejects.toThrow("other");
  });

  it("asks every part at once when told to, still halves a failed one, and settles them all before it throws (D-635)", async () => {
    const started: string[] = [];
    const lost: string[] = [];
    let running = 0;
    let most = 0;
    const last = await inHalves(
      [[p("a"), p("b")], [p("c")], [p("d")]],
      (part) => lost.push(ids(part)),
      async (part) => {
        started.push(ids(part));
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        if (ids(part) === "ab" || ids(part) === "b") throw broke;
      },
      { together: true },
    );
    expect(started.slice(0, 3)).toEqual(["ab", "c", "d"]);
    expect(most).toBeGreaterThanOrEqual(3);
    expect([...started].sort()).toEqual(["a", "ab", "b", "c", "d"]);
    expect(lost).toEqual(["b"]);
    expect(last).toBe(broke);

    // A failure that stops the read waits for the parts still running before it is thrown.
    let finished = 0;
    await expect(
      inHalves(
        [[p("a")], [p("b")]],
        () => undefined,
        async (part) => {
          if (ids(part) === "a") throw new Error("spend");
          await new Promise((r) => setTimeout(r, 10));
          finished++;
        },
        { together: true },
      ),
    ).rejects.toThrow("spend");
    expect(finished).toBe(1);
  });
});
