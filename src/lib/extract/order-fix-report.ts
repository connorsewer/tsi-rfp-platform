import { changedOutputs, example, type OrderFixPlan } from "./order-fix";

/** Writers work on these now (11-07), so the list says so by name. */
const IN_USE = [/oakland/i, /corvallis/i, /oregon/i];

const yes = (b: boolean) => (b ? "yes" : "no");
const rows = (n: number) => `${n} ${n === 1 ? "row moves" : "rows move"}`;

/**
 * D-429. The dry run's plain list: one line per RFP, no ordinals and no ids, then the RFPs left alone. The
 * last section names each RFP's id, for the undo command only.
 */
export function orderFixReport(plan: OrderFixPlan): string[] {
  const out: string[] = [];
  if (!plan.rfps.length) out.push("No RFP changes order.");
  for (const p of plan.rfps) {
    const c = changedOutputs(p);
    const ex = example(p, "word") ?? example(p, "contract") ?? example(p, "list");
    const used = IN_USE.some((r) => r.test(p.rfp_name)) ? " Writers use it now." : "";
    const shared = p.shared ? ` ${p.shared} rows shared a number and now each has its own.` : "";
    out.push(
      `- ${p.rfp_name}: ${rows(p.moved)}.${ex ? ` Before: ${ex.before}. After: ${ex.after}.` : ""} The Word response order changes: ${yes(c.word)}. Gates export: ${yes(c.gates)}. Contract exceptions: ${yes(c.contract)}. The Requirements list: ${yes(c.list)}.${shared}${used}`,
    );
  }
  const skipped = plan.skipped.filter((s) => s.reason !== "headings" && s.reason !== "practice");
  const headed = plan.skipped.filter((s) => s.reason === "headings").length;
  if (skipped.length || headed) {
    out.push("", "Left alone:");
    for (const s of skipped) {
      const why = s.reason === "a person moved rows here" ? "a person moved rows here; this list will show the order a person set" : s.reason === "in review" ? "its response is in review; add it with --include only on Connor's word" : s.reason;
      out.push(`- ${s.rfp_name}: ${why}.`);
    }
    if (headed) out.push(`- ${headed} RFPs with headings: they already read in their stored order.`);
  }
  if (plan.rfps.length) {
    out.push("", "For --undo only:");
    for (const p of plan.rfps) out.push(`- ${p.rfp_name}: ${p.rfp_id}`);
  }
  return out;
}
