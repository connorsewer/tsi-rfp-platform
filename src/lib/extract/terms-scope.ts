import { and, eq, inArray, ne } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { recordEvents } from "@/lib/domain/events";
import { policy } from "@/config/policy";
import { package_items, requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { typeByRule } from "@/lib/domain/actor-kind";
import { personWorkedOn } from "@/lib/draft/untouched";
import type { Principal } from "@/lib/actions/principal";
import { txDb } from "@/lib/domain/tx";
import { fileOfRows } from "./list-confirm";
import { inDocumentOrder, REMOVED_STATUS } from "./outline";
import { SET_ASIDE_WORDS, TERMS_SCOPE, termsPlace } from "./read-scope";
import { removedRows } from "./removed-rows";
import { putBackRow } from "./requirement-undo";

/** Who the set-aside events name: Signet, as a rule after the reads. */
export const TERMS_SCOPE_ACTOR = "extract.termsScope";

/**
 * R1 (Lite gap review item 2). In each file typed `terms`, the rows `termsPlace` sets aside leave the list with
 * the reason `terms_scope`, in one batch under `correlation_id`. Each event carries the row's kind and level, so
 * Put back (requirement-undo.ts) returns it as it was. A row with a gate (not recorded as not a gate), a row a
 * person worked on or edited, and every row outside a terms file stay as they are. Returns how many it set aside.
 */
export function applyTermsScope(db: Db, input: { rfp_id: string; correlation_id: string; package_item_id?: string }): { set_aside: number } {
  if (!policy.reading.terms_scope.value) return { set_aside: 0 };
  const terms = new Set(
    db
      .select({ id: package_items.package_item_id })
      .from(package_items)
      .where(and(onPackage(input.rfp_id), eq(package_items.document_type, "terms"), ne(package_items.version_status, "reference")))
      .all()
      .map((f) => f.id)
      .filter((id) => !input.package_item_id || id === input.package_item_id),
  );
  if (!terms.size) return { set_aside: 0 };
  const rows = inDocumentOrder(db, input.rfp_id);
  const fileOf = fileOfRows(db, input.rfp_id, rows);
  const mine = rows.filter((r) => terms.has(fileOf.get(r.requirement_id) ?? ""));
  if (!mine.length) return { set_aside: 0 };
  const ids = mine.map((r) => r.requirement_id);
  const gated = new Set(
    db
      .select({ r: requirement_gates.requirement_id })
      .from(requirement_gates)
      .where(and(inArray(requirement_gates.requirement_id, ids), ne(requirement_gates.final_disposition, "not_a_gate")))
      .all()
      .map((g) => g.r),
  );
  // A row anyone but Signet changed is theirs: its kind came from a person.
  const touched = new Set(
    db
      .select({ id: workflow_events.related_object_id, actor_type: typeByRule() })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.related_object_type, "requirement"), inArray(workflow_events.related_object_id, ids)))
      .all()
      .filter((e) => e.actor_type !== "system")
      .map((e) => e.id),
  );
  const out = mine.filter((r) => termsPlace(r, { gated: gated.has(r.requirement_id), personWorked: touched.has(r.requirement_id) || personWorkedOn(db, r.requirement_id) }) === "set_aside");
  if (!out.length) return { set_aside: 0 };
  db.transaction((tx) => {
    tx.update(requirements)
      .set({ status: REMOVED_STATUS, kind: "boilerplate", heading_level: null })
      .where(inArray(requirements.requirement_id, out.map((r) => r.requirement_id)))
      .run();
    recordEvents(
      tx,
      out.map((r) => ({
        correlation_id: input.correlation_id,
        rfp_id: input.rfp_id,
        event_type: "requirement.removed" as const,
        actor_type: "system" as const,
        actor_id: TERMS_SCOPE_ACTOR,
        previous_state: r.kind,
        new_state: REMOVED_STATUS,
        reason: SET_ASIDE_WORDS[TERMS_SCOPE],
        related_object_type: "requirement",
        related_object_id: r.requirement_id,
        metadata: { text: r.requirement_text, label: r.source_label, kind: r.kind, heading_level: r.heading_level, status: r.status, reason: TERMS_SCOPE },
      })),
    );
  });
  return { set_aside: out.length };
}

/** The reason Activity shows beside each row a Put back all brought back. */
export const PUT_BACK_ALL = "Put back with the rest of the file's contract text.";

/**
 * Every row of one file that the terms rule set aside, and that is still off the list as the rule left it, comes back
 * as it was, each by Put back (requirement-undo.ts), under the principal's correlation id. A person runs it from the
 * file's group under Left off the list; a type change away from terms runs it as Signet. Returns how many came back.
 */
export function putBackTermsScope(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, input: { rfp_id: string; package_item_id: string }): { put_back: number } {
  const rows = removedRows(db, input.rfp_id).filter((r) => r.reason === SET_ASIDE_WORDS[TERMS_SCOPE] && r.file === input.package_item_id);
  let put_back = 0;
  db.transaction((t) => {
    const tx = txDb(t);
    for (const r of rows) if (putBackRow(tx, principal as Principal, { rfp_id: input.rfp_id, requirement_id: r.id }, PUT_BACK_ALL).ok) put_back++;
  });
  return { put_back };
}

/**
 * Set-asides follow the file's type (Code, rev 2): a file changed to terms has the rule run on it, and a file changed away
 * from terms gets its set-aside rows back, under the change's own correlation id so one Undo takes back both.
 */
export function followTermsScope(db: Db, input: { rfp_id: string; package_item_id: string; from: string; to: string; correlation_id: string }): void {
  if (input.from === input.to) return;
  if (input.to === "terms") applyTermsScope(db, { rfp_id: input.rfp_id, package_item_id: input.package_item_id, correlation_id: input.correlation_id });
  else if (input.from === "terms") putBackTermsScope(db, { actor_id: TERMS_SCOPE_ACTOR, correlation_id: input.correlation_id, via: "task" }, input);
}
