import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { outlineReaderTask, type OutlineReadOutputT } from "@/lib/ai-gateway/tasks/outline-reader";
import type { DeliverableKind, FixedPartType, OutlineItemKind } from "@/lib/response/kinds";

/**
 * What the RFP asks TSI to send, read by AI-TASK-048 across the whole package. The app gives the model
 * short ids (F1 for a file, P1 for a passage) and maps them back; an id it did not give is refused and
 * counted, never guessed. The result names files by name and passages by the caller's own ids.
 */

export interface OutlinePackage {
  files: { name: string; type: string }[];
  /** In reading order; `id` is the caller's own (a passage id or a requirement id). */
  passages: { id: string; file: string; page?: number; text: string }[];
}

export interface OutlineItem {
  id: string;
  kind: OutlineItemKind;
  words: string;
  print_words: boolean;
  parent: string | null;
  order: number;
  covers: string[];
  fixed_type: FixedPartType | null;
}

/** D-575: a format rule as the RFP states it, with the caller's passage ids. `format.ts` turns it into a format. */
export interface FormatRule {
  font: string | null;
  min_size_pt: number | null;
  line_spacing: number | null;
  margins_in: number | null;
  /** The size holds for every word, headers and footers too. */
  all_text: boolean;
  /** The RFP leaves the rule open (a choice, "or similar"), or two passages disagree, so a person should check it. */
  unsure: boolean;
  said_in: string[];
}

export interface OutlineDeliverable {
  id: string;
  kind: DeliverableKind;
  name: string;
  file: string | null;
  said_in: string[];
  /** Null or left out: the RFP states no format rule for it. */
  format?: FormatRule | null;
  items: OutlineItem[];
}

export type OutlineReadResult =
  | { status: "read"; deliverables: OutlineDeliverable[]; ai_run_id: string; refused: { ids: number; parents: number } }
  | { status: "not_read"; ai_run_id: string | null; why: string };

/** A long passage shows its start and end, so one table dump cannot crowd out the rest of the package. */
const HEAD = 700;
const TAIL = 200;
export function shownPassage(id: string, file: string, page: number | undefined, text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const words = t.length > HEAD + TAIL + 20 ? `${t.slice(0, HEAD)} … ${t.slice(-TAIL)}` : t;
  return `<${id}|${file}${page !== undefined ? ` p.${page}` : ""}> ${words}`;
}

export async function readOutline(gateway: Pick<AiGateway, "generate">, pkg: OutlinePackage, ctx: { rfp_id: string | null; correlation_id: string; spend_owner?: string }): Promise<OutlineReadResult> {
  const fileId = new Map(pkg.files.map((f, i) => [f.name, `F${i + 1}`]));
  const fileName = new Map(pkg.files.map((f, i) => [`F${i + 1}`, f.name]));
  const passageId = new Map<string, string>();
  const lines: string[] = [];
  pkg.passages.forEach((p, i) => {
    const pid = `P${i + 1}`;
    passageId.set(pid, p.id);
    lines.push(shownPassage(pid, fileId.get(p.file) ?? "F?", p.page, p.text));
  });

  let run;
  try {
    run = await gateway.generate(
      outlineReaderTask,
      { files: pkg.files.map((f) => ({ id: fileId.get(f.name)!, name: f.name, type: f.type })), passages: { source_object_type: "rfp_package", source_object_id: ctx.rfp_id ?? "package", text: lines.join("\n") } },
      { rfp_id: ctx.rfp_id, correlation_id: ctx.correlation_id, ...(ctx.spend_owner ? { spend_owner: ctx.spend_owner } : {}) },
    );
  } catch (e) {
    return { status: "not_read", ai_run_id: null, why: e instanceof Error ? e.message : "the read failed" };
  }
  if (run.output.status !== "ok" || !run.output.result) return { status: "not_read", ai_run_id: run.ai_run_id, why: "the read did not finish" };
  return { status: "read", ai_run_id: run.ai_run_id, ...mapBack(run.output.result, passageId, fileName) };
}

/** Maps the model's ids back to the caller's, refusing any id it was not given. */
export function mapBack(read: NonNullable<OutlineReadOutputT["result"]>, passageId: ReadonlyMap<string, string>, fileName: ReadonlyMap<string, string>) {
  const refused = { ids: 0, parents: 0 };
  const passages = (ids: string[]) => {
    const out: string[] = [];
    for (const id of ids) {
      const mine = passageId.get(id.trim().toUpperCase());
      if (mine === undefined) refused.ids++;
      else if (!out.includes(mine)) out.push(mine);
    }
    return out;
  };
  const deliverables = read.deliverables.map((d): OutlineDeliverable => {
    let file: string | null = null;
    if (d.file !== null) {
      file = fileName.get(d.file.trim().toUpperCase()) ?? null;
      if (file === null) refused.ids++;
    }
    const ids = new Set(d.items.map((i) => i.id));
    // A parent that is not an item of this deliverable, or the item itself, puts the item at the top.
    const parent = new Map<string, string | null>();
    for (const i of d.items) {
      const ok = i.parent === null || (i.parent !== i.id && ids.has(i.parent));
      if (!ok) refused.parents++;
      parent.set(i.id, ok ? i.parent : null);
    }
    // A parent chain that comes back to the item is a loop, not a tree: the item goes to the top.
    for (const i of d.items) {
      const seen = new Set<string>();
      for (let p = parent.get(i.id) ?? null; p !== null && !seen.has(p); p = parent.get(p) ?? null) {
        if (p === i.id) {
          parent.set(i.id, null);
          refused.parents++;
          break;
        }
        seen.add(p);
      }
    }
    return {
      id: d.id,
      kind: d.kind,
      name: d.name,
      file,
      said_in: passages(d.said_in),
      // A read recorded before the rule existed has no format: it states none.
      format: d.format ? { font: d.format.font?.trim() || null, min_size_pt: d.format.min_size_pt, line_spacing: d.format.line_spacing, margins_in: d.format.margins_in, all_text: d.format.all_text === true, unsure: d.format.unsure === true, said_in: passages(d.format.said_in) } : null,
      items: d.items.map((i) => ({
        id: i.id,
        kind: i.kind,
        words: i.words,
        print_words: i.print_words,
        parent: parent.get(i.id) ?? null,
        order: i.order,
        covers: passages(i.covers),
        fixed_type: i.kind === "fixed_part" ? i.fixed_type : null,
      })),
    };
  });
  return { deliverables, refused };
}
