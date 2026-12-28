import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * D-305 PR 6: the words the plain-English audit (10-26) took out of the app, so they can't come back. Some readers
 * use English as a second language: an idiom, or a word with a second everyday meaning, reads as something else.
 * Each rule names the word a page uses instead. The Ask manual holds the same list.
 */
export const PLAIN_RULES: Array<{ name: string; pattern: RegExp; use: string }> = [
  { name: "on its own", pattern: /\bon (?:its|their) own\b/i, use: "say who or what does it: “with no work from you”, “separately”" },
  { name: "lands here", pattern: /\blands? here\b/i, use: "“shows here”" },
  { name: "in step", pattern: /\bin step\b/i, use: "“the same in both”" },
  { name: "your move", pattern: /\byour move\b/i, use: "“Your next step”" },
  { name: "who's on it", pattern: /\bwho['’]s on it\b/i, use: "“Who works on it”" },
  { name: "park", pattern: /\bPark(?:ed)?\b/, use: "“Keep for later”, “Wait until…”" },
  { name: "on file", pattern: /\bon file\b/i, use: "“saved”, “existing”" },
  { name: "SME", pattern: /\bSMEs?\b/, use: "“expert”" },
  { name: "can't", pattern: /\bcan(?:['’]|&apos;|&rsquo;)t\b(?! Meet\b)/i, use: "“cannot” (the CRM's picklist value “RFP Requirement - TSI Can't Meet” keeps its text)" },
  { name: "contraction", pattern: /\b(?:(?:does|did|is|are|was|were|has|have|had|could|would|should|do|must|need|wo)n(?:['’]|&apos;|&rsquo;)t|(?:it|there|what|that|here|who|where|how|let|I|you|we|they)(?:['’]|&apos;|&rsquo;)(?:s|ll|ve|re|d|m))\b/i, use: "the two words: “does not”, “it is”, “you will”, “we have”" },
  { name: "must-have", pattern: /\bmust-have\b/i, use: "“a requirement that can make TSI not eligible”" },
  { name: "rule out", pattern: /\brules? (?:TSI )?out\b/i, use: "“make TSI not eligible”" },
  { name: "print", pattern: /\b(?:Not printed|prints? (?:as|in)|[Hh]ow it prints|As it prints)\b/, use: "“include”, “Not included”" },
  { name: "taken off", pattern: /\b(?:Taken|Take) off\b/, use: "“Removed”, “Remove”" },
  { name: "over the suggestion", pattern: /\bover the suggestion\b/i, use: "“different from the suggestion”" },
  { name: "cleanup pass", pattern: /\bcleanup pass\b/i, use: "“library check”" },
  { name: "still holds", pattern: /\bstill holds\b/i, use: "“is still correct”" },
  { name: "candidate blocker", pattern: /\bcandidate blockers?\b/i, use: "“possible blocker”" },
  { name: "disposition", pattern: /(?<![Cc]ontent-)\b[Dd]ispositions?\b(?! \(Won)/, use: "“decision” (the CRM field “Disposition (Won / Lost)” and the Content-Disposition header keep theirs)" },
  { name: "settle", pattern: /\b[Ss]ettl(?:e|es|ed|ing)\b/, use: "“decide”, “resolve”" },
  { name: "ship", pattern: /\bship(?:s|ped|ping)?\b/i, use: "“go to the buyer”, “sent”" },
  { name: "hold up", pattern: /\b(?:holds?|held) up\b(?! to)/i, use: "“stops”, “delays”" },
  { name: "pick", pattern: /(?:^|[.!?]\s+)Pick (?:a|an|the|one|who|what|which|where|at least|from)\b/, use: "“Choose” (D-376: “Select rows”, never “Pick rows”)" },
  { name: "come round", pattern: /\bcomes? (?:a)?round\b/i, use: "“is checked again”" },
  { name: "cadence", pattern: /\b[Cc]adences?\b/, use: "“schedule”, “how often it is checked again”" },
  { name: "page furniture", pattern: /\bpage furniture\b/i, use: "“page numbers or headers”" },
  { name: "run extraction", pattern: /\bRun extraction\b/, use: "“Read the files”" },
  { name: "the system", pattern: /\bthe system\b|\bsystem (?:suggest|recommend|read|noticed)\w*/i, use: "“Signet” (D-657; the page Settings › System keeps its name)" },
  { name: "sure", pattern: /\bsure\b/i, use: "say what happens; never ask if someone is sure" },
];

/** Where a person reads the text: the app, its pages and the lines its acts write. Prompts and context a model reads, test fixtures and the agent API are left out. */
const SKIP = /\/__fixtures__\/|^lib\/(?:ai-gateway\/|agent\/|ask\/eval\/|ask\/manual\.ts$|extract\/passage-read\.ts$|decide\/context\.ts$|design\/plain-words(?:-left)?\.ts$)/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.(?:test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

/** The words in a file a person can read: its string literals, template parts and JSX text. Comments never count. */
export function readableStrings(code: string, tsx: boolean): Array<{ line: number; text: string }> {
  const sf = ts.createSourceFile("x", code, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<{ line: number; text: string }> = [];
  const visit = (n: ts.Node) => {
    let text: string | undefined;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) text = n.text;
    else if (ts.isJsxText(n)) text = n.getText();
    // A key, a class list or an id is one word in lower case; words a person reads have a space or a capital,
    // or a short form's apostrophe (`it's ${state}` is a template head with neither).
    if (text && (/\s/.test(text.trim()) || /^\s+\S/.test(text) || /^[A-Z]/.test(text.trim()) || /\w['’]\w/.test(text))) out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text });
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Each file and rule with at least one hit, and how many: "components/x.tsx:can't" → 2. */
export function plainWordCounts(src = join(process.cwd(), "src")): Map<string, { n: number; lines: number[] }> {
  const counts = new Map<string, { n: number; lines: number[] }>();
  for (const file of sources(src)) {
    const rel = file.slice(src.length + 1).split("\\").join("/");
    if (SKIP.test(rel)) continue;
    for (const s of readableStrings(readFileSync(file, "utf8"), file.endsWith(".tsx"))) {
      for (const rule of PLAIN_RULES) {
        const hits = s.text.match(new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : rule.pattern.flags + "g"))?.length ?? 0;
        if (!hits) continue;
        const key = `${rel}:${rule.name}`;
        const c = counts.get(key) ?? { n: 0, lines: [] };
        c.n += hits;
        c.lines.push(s.line);
        counts.set(key, c);
      }
    }
  }
  return counts;
}
