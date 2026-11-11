/**
 * D-428. The weekly walk's report, from Playwright's JSON results. Always written, also when every flow
 * passes. Words: "Weekly walk", "flows", "Passed", "Look at this", "Failed". No stack, no ids.
 */

export type FlowStatus = "Passed" | "Look at this" | "Failed" | "Skipped";

export interface FlowResult {
  title: string;
  status: FlowStatus;
  /** What a person sees when the flow fails, in one plain sentence. */
  sees: string | null;
  shot: string | null;
}

interface JsonResult {
  status: string;
  attachments?: { name: string; path?: string }[];
}
interface JsonTest {
  status?: string;
  annotations?: { type: string; description?: string }[];
  results: JsonResult[];
}
interface JsonSpec {
  title: string;
  tests: (JsonTest & { projectName?: string })[];
}
interface JsonSuite {
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}

/** Each flow of the walk project, with Passed (first try), Look at this (failed, then passed) or Failed (failed twice). */
export function flowsOf(json: { suites?: JsonSuite[] }): FlowResult[] {
  const out: FlowResult[] = [];
  const visit = (s: JsonSuite) => {
    for (const spec of s.specs ?? []) {
      for (const t of spec.tests) {
        if (t.projectName && t.projectName !== "walk") continue;
        const ok = t.results.filter((r) => r.status === "passed").length;
        const bad = t.results.filter((r) => r.status === "failed" || r.status === "timedOut" || r.status === "interrupted");
        const status: FlowStatus = t.results.every((r) => r.status === "skipped") ? "Skipped" : ok && !bad.length ? "Passed" : ok ? "Look at this" : "Failed";
        const shot = [...bad].reverse().flatMap((r) => r.attachments ?? []).find((a) => a.name === "screenshot" && a.path)?.path ?? null;
        out.push({ title: spec.title, status, sees: t.annotations?.find((a) => a.type === "sees")?.description ?? null, shot });
      }
    }
    for (const c of s.suites ?? []) visit(c);
  };
  for (const s of json.suites ?? []) visit(s);
  return out;
}

/** "Tuesday, Nov 10", as the app writes dates. */
const day = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "long", day: "numeric", month: "short" }).format(d);

export const MAX_LINES = 10;

/** The report. `notWalked` names the steps the walk leaves out because they call a model. */
export function walkReport(flows: FlowResult[], opts: { at: Date; bugList: string; notWalked: string[] }): string {
  const walked = flows.filter((f) => f.status !== "Skipped");
  const passed = walked.filter((f) => f.status !== "Failed");
  const second = walked.filter((f) => f.status === "Look at this");
  const failed = walked.filter((f) => f.status === "Failed");
  const lines = [`Weekly walk, ${day(opts.at)}: ${passed.length} of ${walked.length} flows passed${second.length ? `, ${second.length} of them on a second try` : ""}.`];
  // The path goes last with no full stop after it, so it copies whole.
  for (const f of failed.slice(0, MAX_LINES)) lines.push(`Failed: ${f.sees ?? `${f.title} did not finish.`} Flow: ${f.title}.${f.shot ? ` Screenshot: ${f.shot}` : ""}`);
  if (failed.length > MAX_LINES) lines.push(`And ${failed.length - MAX_LINES} more. The bug list: ${opts.bugList}`);
  for (const f of second.slice(0, Math.max(0, MAX_LINES - failed.length))) lines.push(`Look at this: ${f.title} failed once, then passed on a second try. Run it again to see if it repeats.`);
  const skipped = flows.filter((f) => f.status === "Skipped");
  if (skipped.length) lines.push(`Not walked yet: ${skipped.map((f) => f.title).join(" · ")}.`);
  if (opts.notWalked.length) lines.push(`Not walked, because they use AI and the walk spends nothing: ${opts.notWalked.join(", ")}. Ask has its own replays on every PR.`);
  return lines.join("\n");
}

/** When the walk could not run at all. */
export const didNotRun = (why: string) => `The walk did not run: ${why}.`;
