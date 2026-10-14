import { fileReads } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";
import { backgroundKind } from "@/lib/ingest/file-roles";
import { plainMissing } from "@/lib/ingest/missing";
import { packagePage } from "@/lib/ingest/package-page";
import { scanSummary } from "@/lib/ingest/passages/scan-bands";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";

/** Files and checks: the Triage attestation, the files, what may be missing, the addenda to check. */
export const packageView = defineView({
  route: "/rfps/[rfp_id]/package",
  title: "Files and checks",
  read: ({ db, params }) => {
    const p = packagePage(db, params.rfp_id);
    if (!p) return null;
    const name = (id: string) => actorName(id, p.roster);
    // The line the Files page shows under a file read from a scan, in full: how its scanned pages were read.
    const scans = new Map(fileReads(db, params.rfp_id).flatMap((r) => (r.scan ? [[r.package_item_id, r.scan] as const] : [])));
    const scanLine = (id: string) => {
      const s = scans.get(id);
      return s ? (s.reading ? `Reading ${count(s.pending || s.pictures + s.layers + s.not_read.length, "scanned page")}` : scanSummary(s)) : null;
    };
    // A file's name is the buyer's; so is anything the reader took from their files.
    const file = (f: { original_filename: string; note: string | null }) => ({ name: outside("buyer_file", f.original_filename), note: f.note });
    return {
      state: p.pillAgrees ? p.state : null,
      attested: p.attestedBy ? { by: name(p.attestedBy.by), at: p.attestedBy.at, files_since: p.filesSinceAttest } : null,
      checklist: p.checklist
        ? {
            portal: p.defaults.portal ? { name: p.checklist.portal_name, url: p.checklist.portal_url } : null,
            known_gaps: p.checklist.known_gaps,
            access_blockers: p.checklist.access_blockers,
          }
        : null,
      files: p.items.map((i) => {
        const fix = p.corrected.get(i.package_item_id);
        const bg = backgroundKind(i);
        const untyped = p.notInventoried.has(i.package_item_id) && !fix?.fields.has("document_type");
        return {
          id: i.package_item_id,
          name: outside("buyer_file", i.original_filename ?? i.normalized_display_name),
          type: untyped ? null : bg ? bg : i.document_type,
          version: p.changes.superseded_by.has(i.package_item_id) ? "superseded" : i.version_status,
          // Background files are never read for requirements; Ask can read and cite them.
          role: bg ? "background" : "rfp_document",
          ...(bg === "earlier_round" && p.years.get(i.package_item_id) ? { year: p.years.get(i.package_item_id) } : {}),
          required: i.required_for_response,
          pages: i.page_count,
          size_bytes: i.size_bytes,
          passages: p.chunkStats.get(i.package_item_id)?.n ?? 0,
          ...(scanLine(i.package_item_id) && { scan: scanLine(i.package_item_id) }),
          corrected_by: fix ? name(fix.by) : null,
        };
      }),
      arrived_since_inventory: p.changes.since_inventory.map(file),
      arrived_since_attestation: p.attestedBy ? p.changes.since_attestation.map(file) : [],
      reading: p.reading,
      // The first read is the act until requirements are read and every file is typed.
      first_read_due: p.firstRead,
      // The fixed wording when the item is one of the usual kinds; otherwise the reader's own note.
      suspected_missing: p.missing.open.map((item) => plainMissing(item)?.line ?? outside("buyer_file", item)),
      handled_missing: p.missing.handled.map((h) => ({ item: plainMissing(h.item)?.line ?? outside("buyer_file", h.item), by: name(h.by), at: h.at, note: h.note })),
      addenda_to_check: p.addenda.map((a) => ({
        id: a.package_item_id,
        name: outside("buyer_file", a.name),
        added_at: a.added_at,
        mentions: a.mentions.map((m) => ({ requirement_id: m.requirement_id, label: m.label, excerpt: outside("buyer_file", m.excerpt), answer_status: m.answer_status, found_by: m.by ?? "label" })),
        dates: a.dates.map((d) => ({ field: d.field, current: d.current, proposed: d.proposed, excerpt: outside("buyer_file", d.excerpt) })),
        answers_to_look_at: a.drafted,
        asks_new: a.added.map((r) => ({ label: r.source_label, kind: r.kind, text: outside("buyer_file", r.requirement_text) })),
        rechecks: a.rechecks.map((r) => ({ requirement_id: r.requirement_id, label: r.label, excerpt: outside("buyer_file", r.excerpt), how: r.how })),
      })),
    };
  },
});
