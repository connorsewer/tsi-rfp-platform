import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { rfpShortName } from "@/lib/rfp/short-name";
import { senderName } from "@/lib/review/reminder-actions";
import { buildGatesExport, exportError, exportGates, EXPERT_GROUPS, GROUP_WORDS, pickGates, recordGatesExport, RFP_NOT_FOUND, seesRfp, type ExportChoice } from "./gates-export";

/**
 * D-398. Ask's way to the gate download (D-395), the same act the page's Copy text runs. It is a card, always:
 * the person presses it. Excel or Word gives the person a link to the file, and the file records itself when it
 * downloads, as the page's does, so a press that never downloads records nothing. Text records the copy on the
 * press and gives the words with a Copy button. Nothing is sent to anyone, and nothing marks a gate as asked.
 */

const FORMATS = ["xlsx", "docx", "text"] as const;
const FORMAT_WORDS = { xlsx: "Excel", docx: "Word", text: "text to copy" } as const;

const input = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  group: z.enum(EXPERT_GROUPS).nullish().describe("One expert group: finance, compliance, hr, it or other. Null for every group."),
  gates: z.enum(["open", "every"]).nullish().transform((v) => v ?? "open").describe("open: only the gates no one has decided (the usual choice). every: decided gates too. Null for open."),
  format: z.enum(FORMATS).describe("xlsx (Excel), docx (Word), or text to copy into an email."),
  file_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,80}$/)
    .nullish()
    .describe("Only the gates from this one file of the RFP, as the Gates view's File filter has it. Null for every file."),
});
type Input = z.output<typeof input>;

const choiceOf = (i: Input): ExportChoice => ({ group: i.group ?? null, open: i.gates === "open", file: i.file_id ?? null });
const gatesWord = (n: number, c: ExportChoice) => `${n} ${c.open ? "open " : ""}${c.group ? `${GROUP_WORDS[c.group]} ` : ""}${n === 1 ? "gate" : "gates"}`;

function picked(db: Db, i: Input, actor_id: string) {
  if (!seesRfp(db, i.rfp_id, actor_id)) return null;
  const choice = choiceOf(i);
  return { choice, gates: pickGates(exportGates(db, i.rfp_id), choice) };
}

/** The download row's name in plain words: "Open Finance gates, FAU College of Medicine". No id. */
function fileName(db: Db, rfp_id: string, c: ExportChoice): string {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const what = `${c.open ? "Open " : ""}${c.group ? `${GROUP_WORDS[c.group]} ` : ""}gates`;
  // The RFP read in full, never cut (Design, 6 Nov): its title before " - ", or its short name when it has none.
  const head = rfp?.rfp_name.split(/\s+[-–]\s+/)[0]?.trim();
  const named = rfp ? (head && head !== rfp.rfp_name ? head : rfpShortName(rfp).replace(/…$/, "")) : null;
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}${named ? `, ${named}` : ""}`;
}

/** The page's link to the file, with the choice in its address: the route checks the person and records the download. */
export function gatesFilePath(i: Pick<Input, "rfp_id" | "format">, choice: ExportChoice): string {
  const params = new URLSearchParams({ format: i.format });
  if (choice.group) params.set("group", choice.group);
  if (!choice.open) params.set("gates", "every");
  if (choice.file) params.set("file", choice.file);
  return `/rfps/${encodeURIComponent(i.rfp_id)}/requirements/gates-export?${params}`;
}

export const GATES_EXPORT_ACTIONS = {
  gates_export: defineAction({
    name: "gates_export",
    title: "Download gates",
    describe: "Makes the RFP's gates, for one expert group or all, as an Excel or Word file or text to copy, for the person to send to experts by email; nothing is sent.",
    lasting: "Signet records who downloaded or copied which gates, and nothing is sent or marked as asked.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { outside: "The file or text is with the person, outside Signet, and the record only notes it." },
    input,
    rfp: (i) => i.rfp_id,
    pressRecordsNothing: (i) => i.format !== "text",
    preview: (i, { db, principal }) => {
      const p = picked(db, i, principal.actor_id);
      if (!p) return refuse("invalid_input", RFP_NOT_FOUND);
      if (p.gates.length === 0) return refuse("invalid_input", `No ${p.choice.open ? "open " : ""}gates${p.choice.group ? ` in ${GROUP_WORDS[p.choice.group]}` : ""}${p.choice.file ? " in that file" : ""}. Choose another group${p.choice.open ? " or every gate" : ""}.`);
      const twins = p.gates.filter((g) => g.same.length > 0).length;
      return {
        says: `${i.format === "text" ? "Copy" : "Download"} ${gatesWord(p.gates.length, p.choice)}${p.choice.file ? " from one file" : ""} as ${FORMAT_WORDS[i.format]}, to send to experts by email. Nothing is sent.${twins ? ` ${twins === 1 ? "1 has" : `${twins} have`} exactly the same words as another gate. The file names the pairs.` : ""}`,
        shows: { gates: p.gates.length, group: p.choice.group, open_only: p.choice.open, file: p.choice.file, format: i.format },
        versions: { [`gates:${i.rfp_id}`]: digest(p.gates.map((g) => g.id).join(","), p.choice.open) },
      };
    },
    refresh: (i) => [`/rfps/${i.rfp_id}/activity`],
    run: async (i, { db, principal }) => {
      const p = picked(db, i, principal.actor_id);
      if (!p) return { ok: false, message: RFP_NOT_FOUND };
      if (p.gates.length === 0) return { ok: false, message: "No gates match this choice. Choose another group." };
      const words = gatesWord(p.gates.length, p.choice);
      if (i.format !== "text") return { ok: true, message: `Ready: ${words} as ${FORMAT_WORDS[i.format]}. Press Download below. Signet records the download under your name. Nothing was sent.`, download: { path: gatesFilePath(i, p.choice), name: `${fileName(db, i.rfp_id, p.choice)} (${FORMAT_WORDS[i.format]})` }, count: p.gates.length };
      try {
        const built = await buildGatesExport(db, i.rfp_id, p.choice, "text", senderName(db, principal), principal.actor_id);
        recordGatesExport(db, i.rfp_id, principal.actor_id, p.choice, "text", built.ids, principal.via === "ask" ? "ask" : "page");
        return { ok: true, message: `Here are ${words} as text. Press Copy text, then paste them into your own email. Nothing was sent.`, copy_text: built.text ?? "", count: built.count };
      } catch (err) {
        return { ok: false, message: exportError(err) };
      }
    },
  }),
};
