import { Paragraph } from "docx";
import { brandedDocx, BRIGHT, DARK, GREY, heading, para, text } from "@/lib/export/word";
import { citeText, type Row, type SummaryWords } from "./words";

/**
 * The go/no-go summary as a short TSI-branded Word file: the house cover and type from
 * `brandedDocx`, then the same words the page shows (`summaryWords`), recommendation first. Built
 * from a frozen version whose outside words were cleaned (`cleanedIn`), so it says exactly what
 * that version said. Sources print as "Solicitation.pdf, page 14".
 */

const sources = (cites: Row["cites"]) => (cites.length ? ` (${cites.map(citeText).join("; ")})` : "");

function row(r: Row): Paragraph {
  return new Paragraph({
    spacing: { after: 80 },
    children: [text(`${r.label}: `, { color: GREY }), text(r.value), text(`${r.note ? `  ${r.note}` : ""}${sources(r.cites)}`, { size: 18, color: GREY })],
  });
}

/** The file travels without the app around it, so it says where its quoted lines come from. */
const QUOTED = "Quoted lines come from the RFP's own files.";

const bullet = (t: string) => para(`• ${t}`, { after: 60 });

export async function goNoGoDocx(w: SummaryWords): Promise<Buffer> {
  const body: Paragraph[] = [
    para(w.headline, { size: 28, bold: true, color: DARK, after: 80 }),
    ...(w.sub ? [para(w.sub, { color: GREY, after: 120 })] : []),
    ...w.conditions.map(bullet),
    ...(w.rationale ? [para(`“${w.rationale}”`, { italics: true, after: 120 })] : []),
  ];
  if (w.team.length) body.push(heading("From the team", 2), ...w.team.flatMap((n) => [para(n.text, { after: 20 }), para(n.who, { size: 18, color: GREY, after: 100 })]));
  if (w.glance.length) body.push(heading("At a glance", 2), ...w.glance.map(row));
  for (const p of w.parts) {
    const nothing = !p.rows.length && !p.lines.length && !p.items.length;
    if (nothing && !p.empty) continue;
    body.push(heading(p.title, 2));
    if (p.lead) body.push(para(p.lead, { color: BRIGHT, after: 80 }));
    if (nothing) body.push(para(p.empty, { color: GREY }));
    body.push(...p.rows.map(row));
    for (const l of p.lines)
      body.push(new Paragraph({ spacing: { after: 80 }, children: [text(`${l.kind}: `, { color: GREY }), text(l.text), text(sources(l.cites), { size: 18, color: GREY })] }));
    body.push(...p.items.map(bullet));
  }
  body.push(para("", { after: 240 }));
  if (w.stale) body.push(para(w.stale, { size: 18, bold: true }));
  body.push(...[...w.footer, QUOTED].map((f) => para(f, { size: 18, color: GREY, after: 40 })));
  return brandedDocx({ title: w.title, subtitle: w.eyebrow, lines: w.about ? [w.about] : [] }, body);
}

/** "Go-no-go summary - Patient billing.docx", safe for a file system. */
export const goNoGoFileName = (title: string) => `Go-no-go summary - ${title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80)}.docx`;
