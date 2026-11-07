import { changedOutputs, example, type OrderFixPlan, type SkipReason } from "./order-fix";

/**
 * RFPs the writers are working on now (Connor, 11-07: Oakland, Corvallis and the State of Oregon), matched by
 * name. Only for the words "Writers are working on this RFP now." in the list; nothing else reads it. The
 * dry run prints this list in its operator section, so a stale entry shows.
 */
export const IN_USE = [/oakland/i, /corvallis/i, /oregon/i];

export const OPERATOR = "Operator only, do not paste:";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "A", "A and B", "A, B and C". */
const names = (list: readonly string[]) => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);
/** A row the list names "#3" has no number of its own. */
const said = (name: string) => (/^#\d+$/.test(name) ? "a row with no number" : name);

const LEFT_ALONE: Record<Exclude<SkipReason, "headings" | "practice">, string> = {
  "sent or closed": "it was sent or is closed, so it is left alone.",
  "in review": "its response is in review, so it is left alone unless you say yes.",
  "a person moved rows here": "a person moved rows here, so the list will show the order that person set.",
  "a person split, joined or added rows here": "a person split, joined or added rows here, so it keeps the order it has.",
};

/** When the Requirements list reads differently once part 2 makes it read the stored order: that, with one example. Nothing when it does not. */
function listLine(p: Parameters<typeof example>[0], changes: boolean): string {
  if (!changes) return "";
  const ex = example(p, "listAfterPart2");
  const show = (s: string) => s.split(", ").map(said).join(", ");
  return `The list changes once it reads the saved order: yes.${ex ? ` Today: ${show(ex.before)}. Then: ${show(ex.after)}.` : ""}`;
}

/**
 * D-429. The dry run's report. Connor's part first, in plain words: one line per RFP, no ids, no numbers
 * the app keeps, no commands. Then a line for Nikki. Then the operator's part, which is not pasted.
 */
export function orderFixReport(plan: OrderFixPlan): string[] {
  const out: string[] = [];
  if (!plan.rfps.length) out.push("No RFP changes order.");
  for (const p of plan.rfps) {
    const c = changedOutputs(p);
    const ex = example(p, "word") ?? example(p, "contract") ?? example(p, "list");
    const show = (s: string) => s.split(", ").map(said).join(", ");
    out.push(
      [
        `- ${p.rfp_name}: The Word response order changes: ${c.word ? "yes" : "no"}.`,
        `${count(p.moved, "row moves", "rows move")}.`,
        ex ? `Before: ${show(ex.before)}. After: ${show(ex.after)}.` : "",
        c.contract ? "The contract exceptions table changes: yes." : "",
        listLine(p, c.listAfterPart2),
        p.renamed.length ? `${count(p.renamed.length, "row with no number gets", "rows with no number get")} a new name, for example ${p.renamed[0][0]} becomes ${p.renamed[0][1]}.` : "",
        IN_USE.some((r) => r.test(p.rfp_name)) ? "Writers are working on this RFP now." : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  const skipped = plan.skipped.filter((s): s is typeof s & { reason: keyof typeof LEFT_ALONE } => s.reason in LEFT_ALONE);
  const headed = plan.skipped.filter((s) => s.reason === "headings").length;
  if (skipped.length || headed) {
    out.push("", "Left alone:");
    for (const s of skipped) out.push(`- ${s.rfp_name}: ${LEFT_ALONE[s.reason]}`);
    if (headed) out.push(`- ${count(headed, "other RFP has", "other RFPs have")} headings and already read in the order they are saved.`);
  }
  if (plan.rfps.length) {
    const word = plan.rfps.filter((p) => changedOutputs(p).word).map((p) => p.rfp_name);
    const renamed = plan.rfps.find((p) => p.renamed.length)?.renamed[0];
    out.push(
      "",
      "For Nikki:",
      [
        `Nikki, Signet will put the rows of ${names(plan.rfps.map((p) => p.rfp_name))} in the order the Requirements list shows, so the Requirements list, Draft and the Word response read rows in one order.`,
        word.length ? `The Word response order for ${names(word)} changes.` : "",
        renamed ? `A row with no number gets a new name, for example ${renamed[0]} becomes ${renamed[1]}.` : "",
        "Nothing you typed changes. If anything looks wrong, tell Connor and we put it back.",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  out.push(
    "",
    OPERATOR,
    `- "Writers are working on this RFP now." matches names with: ${IN_USE.map((r) => r.source).join(", ")}.`,
    "- An RFP is skipped for a move, split, join or added row even when that act was undone later.",
    '- "The list changes once it reads the saved order" means after D-429 part 2, when the list stops sorting by label.',
    "- Working out the new order takes a short write lock per RFP; nothing is kept.",
  );
  for (const s of plan.skipped.filter((x) => x.reason === "in review")) out.push(`- To include ${s.rfp_name} on Connor's yes: --apply --include ${s.rfp_id}`);
  for (const p of plan.rfps) {
    out.push(`- ${p.rfp_name}: ${p.rfp_id}; ${count(p.changes.length, "row renumbered", "rows renumbered")}${p.shared ? `; ${count(p.shared, "row shared", "rows shared")} a number` : ""}. Put back: --undo ${p.rfp_id}`);
  }
  return out;
}
