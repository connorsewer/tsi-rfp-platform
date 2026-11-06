import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * An event's `metadata.via` says how the act that wrote it arrived (a page's
 * button, Ask, an agent), and `recordEvent` overwrites it with the act's charge (`domain/events.ts`).
 * So nothing under src/lib writes its own `via:` into an event's metadata for anything else: how a
 * form was provided, or where a draft came from, goes under `source`. The few below write `via` for
 * work that arrives outside any act, which has no charge to overwrite it, and the activity views
 * read them by that key. The scan reads `metadata: { … }` literals only, so metadata built in a
 * variable first (`metadata: built`) escapes it: build it inline, or under `source`.
 */
const ARRIVES_OUTSIDE_AN_ACT: Record<string, string> = {
  "library/recheck-packets.ts": "An expert's answer through their review link, read by Activity as the expert's words (`review_link`).",
  "intake/route-link.ts": "An expert's routing answer through their review link (`review_link`).",
  "review/expert-document-view.ts": "An expert's answer, and their \"I'm done\", on a document through their review link (`review_link`), D-270.",
  "review/gate-verdicts.ts": "An expert's verdict on a gate through their review link (`review_link`), D-271.",
  "review/expert-document-files.ts": "An expert taking a file off their \"only confirm\" answer through their review link (`review_link`), D-399.",
  "comments/link.ts": "An expert's reply to a comment through their review link (`review_link`), D-204.",
  "rfp/zoho-import.ts": "The CRM import, which runs outside any act, read by Activity as a CRM note (`zoho_import`).",
  "ask/eval/fixture.ts": "Ask's eval fixture, which writes the comment events of #48's thread as the app's button and the expert's link left them, with no act to charge (D-211).",
  "library/edit.ts": "A library version's arrival as its version row has it (CONTENT_VERSION_VIA); an expert's link edit keeps `review_link`, and an act's charge says how the act arrived.",
};

const lib = join(process.cwd(), "src/lib");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) ? [join(dir, d.name)] : []));

/** The top-level keys of every `metadata: { … }` literal in a file, with the line it starts on. */
function metadataKeys(text: string): Array<{ line: number; keys: string[] }> {
  const out: Array<{ line: number; keys: string[] }> = [];
  for (const m of text.matchAll(/metadata:\s*\{/g)) {
    let depth = 1;
    let top = "";
    for (let i = m.index! + m[0].length; i < text.length && depth > 0; i++) {
      const c = text[i];
      if ("{[(".includes(c)) depth++;
      else if ("}])".includes(c)) depth--;
      else if (depth === 1) top += c;
    }
    const keys = [...top.matchAll(/(?:^|[\s,])([A-Za-z_$][\w$]*)\s*(?=[:,]|$)/g)].map((k) => k[1]);
    out.push({ line: text.slice(0, m.index).split("\n").length, keys });
  }
  return out;
}

describe("an event's metadata.via is how its act arrived, and nothing else (S2e, fork 3)", () => {
  it("is written under src/lib only by work that arrives outside any act", () => {
    const writers = files(lib).flatMap((path) => {
      const file = relative(lib, path);
      return metadataKeys(readFileSync(path, "utf8"))
        .filter((m) => m.keys.includes("via"))
        .map((m) => ({ file, at: `${file}:${m.line}` }));
    });
    expect(writers.filter((w) => !ARRIVES_OUTSIDE_AN_ACT[w.file]).map((w) => w.at)).toEqual([]);
    // Each exception still writes it, so the list never keeps a file that no longer needs it.
    expect(Object.keys(ARRIVES_OUTSIDE_AN_ACT).filter((file) => !writers.some((w) => w.file === file))).toEqual([]);
  });

  it("finds a key however the literal is laid out", () => {
    expect(metadataKeys(`recordEvent(db, { metadata: { artifact: a.name, via: "library" } })`)[0].keys).toContain("via");
    expect(metadataKeys(`metadata: {\n  requirement_id,\n  via,\n  from: { via: 1 },\n}`)[0].keys).toEqual(["requirement_id", "via", "from"]);
    expect(metadataKeys(`metadata: { source: "library", nested: { via: "x" } }`)[0].keys).toEqual(["source", "nested"]);
  });
});
