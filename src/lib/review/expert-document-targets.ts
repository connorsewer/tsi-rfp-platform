import { and, eq, inArray, isNull } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { domain_owners, expert_documents, package_items, people, requirement_gates, sme_questions } from "@/lib/domain/schema";
import { GATEABLE_KINDS } from "@/lib/extract/gateable";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { headingPaths, headingWords, inDocumentOrder } from "@/lib/extract/outline";
import { coverFor, rfpLob } from "@/lib/people/directory";
import { labelFixer } from "@/lib/rfp/source-label";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { confirmAddsGate, sectionGates } from "./expert-document";
import { isReplaced, replacedIds } from "@/lib/ingest/replaces";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * D-270. What "Send to an expert…" needs to say, before anything is sent, for any file or heading on
 * the RFP and any person picked: each open row with its owner and who it's already out to, which
 * file and headings hold it, and the areas on People with who covers each today. The dialog counts
 * from these as the person picks; the act's own card says the same from `planDocumentSend`.
 */

export interface SendItem {
  id: string;
  label: string;
  kind: "gate" | "question";
  owner: { id: string; name: string } | null;
  /** People it's already out to and still open: for them it joins the document as it is. */
  out_to: string[];
  file: string | null;
  headings: string[];
}

export interface SendArea {
  key: string;
  label: string;
  person: { id: string; name: string };
  /** "Away, so Sam Cho" when the area's person is away and the backup covers. */
  note: string | null;
}

export interface SendTargets {
  files: Array<{ id: string; title: string; rows: number }>;
  /** `title` carries the printed number ("1.01 3. Proponent qualifications"); `name` is the heading's own words. */
  /**
   * D-312: `section` is "adds" when rows are under it but none is a gate or a question, in any state: a send adds one
   * gate row for it; "has" when its only gates are rows an earlier send added that way. Either way it is one question.
   */
  /** D-353: `confirm_adds`: "Only confirm we can comply" adds one gate row for the section, which then stands for its mandatory rows. */
  headings: Array<{ id: string; title: string; name: string; file: string | null; section: "adds" | "has" | null; confirm_adds: boolean }>;
  items: SendItem[];
  /** Open reviews, by person and range: the same range can't go to the same person twice. */
  held: Array<{ person_id: string; package_item_id: string | null; heading_requirement_id: string | null }>;
  areas: SendArea[];
  people: Array<{ id: string; name: string; department: string | null }>;
}

const OPEN = ["pending_dispatch_approval", "approved_for_dispatch", "awaiting_response", "overdue"] as const;

const words = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function sendTargets(db: Db, rfp_id: string, now: Date = new Date()): SendTargets {
  const all = inDocumentOrder(db, rfp_id);
  const files = fileOfRows(db, rfp_id, all);
  const paths = headingPaths(all);
  const fix = labelFixer(db, rfp_id);
  const named = rowNamer(db, rfp_id);
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).all();
  const names = new Map(roster.map((p) => [p.id, p.name] as const));
  // As planDocumentSend reads it: boilerplate a person made a gate is asked too (D-284).
  const gateable = all.filter((r) => GATEABLE_KINDS.includes(r.kind));
  const gates = gateable.length ? new Map(db.select().from(requirement_gates).where(inArray(requirement_gates.requirement_id, gateable.map((r) => r.requirement_id))).all().map((g) => [g.requirement_id, g] as const)) : new Map();
  const ownable = gateable.filter((r) => OWNABLE_KINDS.includes(r.kind) || gates.has(r.requirement_id));
  const out = new Map<string, string[]>();
  for (const q of db.select({ id: sme_questions.requirement_id, who: sme_questions.sme_person_id }).from(sme_questions).where(and(eq(sme_questions.rfp_id, rfp_id), inArray(sme_questions.status, [...OPEN]))).all()) {
    if (q.id && q.who) out.set(q.id, [...(out.get(q.id) ?? []), q.who]);
  }
  const added = sectionGates(all, (x) => fix(x.source_label));
  const under = (rows: typeof all) => new Set(rows.flatMap((r) => (paths.get(r.requirement_id) ?? []).map((h) => h.requirement_id)));
  const holding = under(all.filter((r) => r.kind !== "heading"));
  const asking = under(ownable.filter((r) => !added.has(r.requirement_id)));
  const sectionOf = (id: string) => (asking.has(id) || !holding.has(id) ? null : under(ownable).has(id) ? ("has" as const) : ("adds" as const));
  const label = (x: (typeof all)[number]) => fix(x.source_label);
  const confirmAdds = (h: (typeof all)[number]) => confirmAddsGate(all.filter((r) => (paths.get(r.requirement_id) ?? []).some((p) => p.requirement_id === h.requirement_id)), h, gates, label);
  const items: SendItem[] = [];
  for (const r of ownable) {
    const g = gates.get(r.requirement_id);
    // As planDocumentSend reads it: an instruction is a gate once owned, Not a gate and decided gates stay off.
    if (g && (g.final_disposition === "not_a_gate" || g.final_disposition !== "unresolved" || g.decided_by)) continue;
    // D-509: an instruction's person is its expert; a question's own writer is not who it is sent to.
    const owner = r.kind !== "question" && r.expert_person_id ? { id: r.expert_person_id, name: names.get(r.expert_person_id) ?? "someone else" } : null;
    items.push({
      id: r.requirement_id,
      label: named(r),
      kind: g || r.kind === "instruction" ? "gate" : "question",
      owner,
      out_to: out.get(r.requirement_id) ?? [],
      file: files.get(r.requirement_id) ?? null,
      headings: (paths.get(r.requirement_id) ?? []).map((h) => h.requirement_id),
    });
  }
  const counts = new Map<string, number>();
  for (const r of all) {
    const f = files.get(r.requirement_id);
    if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  const fileRows = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const lob = rfpLob(db, rfp_id);
  const areaRows = db.select().from(domain_owners).where(and(isNull(domain_owners.effective_to), eq(domain_owners.role_type, "primary"))).all();
  const seen = new Set<string>();
  const areas: SendArea[] = [];
  for (const a of areaRows) {
    const key = `${a.domain}:${a.subdomain ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cover = coverFor(db, a.domain, { lob, subject: a.subdomain, now });
    if (!cover.ask) continue;
    areas.push({ key, label: a.subdomain ?? words(a.domain), person: { id: cover.ask.person_id, name: cover.ask.name }, note: cover.why === "owner_away" && cover.owner ? `${cover.owner.name} is away, so ${cover.ask.name}` : null });
  }
  return {
    files: fileRows
      .filter((f) => !isReplaced(f, replacedIds(fileRows)))
      .map((f) => ({ id: f.package_item_id, title: (f.normalized_display_name || f.original_filename || "the file").replace(/\.(pdf|docx?|xlsx?)$/i, ""), rows: counts.get(f.package_item_id) ?? 0 })),
    headings: all.filter((r) => r.kind === "heading").map((h) => ({ id: h.requirement_id, title: headingWords(h, (x) => fix(x.source_label)), name: headingWords(h, () => null), file: files.get(h.requirement_id) ?? null, section: sectionOf(h.requirement_id), confirm_adds: confirmAdds(h) })),
    items,
    held: db
      .select({ person_id: expert_documents.person_id, package_item_id: expert_documents.package_item_id, heading_requirement_id: expert_documents.heading_requirement_id })
      .from(expert_documents)
      .where(and(eq(expert_documents.rfp_id, rfp_id), isNull(expert_documents.closed_at)))
      .all(),
    areas: areas.sort((a, b) => a.label.localeCompare(b.label)),
    people: roster.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
  };
}
