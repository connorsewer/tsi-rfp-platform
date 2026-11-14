/**
 * `npx tsx scripts/undo-audit.ts > undo-audit.csv`
 *
 * D-488. Lists every act with how a person takes it back: Undo (this turn reverses it), the act that
 * undoes it, what left Signet, or "No way back yet" for an act on the list of gaps. Reads the act
 * definitions only, never a database, and writes CSV to standard output for the team to mark the acts
 * they were stuck on.
 */
import { definitions } from "@/lib/actions/registry";
import { UNDO_GAPS } from "@/lib/actions/undo-gaps";

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const byName = new Map(definitions().map((d) => [d.name, d] as const));

const rows = definitions()
  .filter((d) => d.class === "do" || d.class === "confirm")
  .map((d) => {
    const back =
      d.undo === "reversed"
        ? "Undo"
        : d.back && "act" in d.back
          ? `Way back: ${byName.get(d.back.act)?.title ?? d.back.act}`
          : d.back
            ? `Left Signet: ${d.back.outside}`
            : UNDO_GAPS.includes(d.name)
              ? "No way back yet"
              : "Missing";
    return [d.name, d.title, d.class === "confirm" ? "A person's word" : "Change", back, d.lasting ?? "", d.describe ?? ""];
  });

console.log(["act", "title", "kind", "way back", "what stays", "what it does"].join(","));
for (const r of rows) console.log(r.map(cell).join(","));
