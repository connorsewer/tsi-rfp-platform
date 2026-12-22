import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { columns, fill, type Json } from "@/lib/actions/act-inputs";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { ASK_FIXTURE_NOW, seedAskFixture, type AskFixture, type AskRfp } from "@/lib/ask/eval/fixture";
import { and, desc, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { departments, document_passages, package_items, people, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { sendDocument } from "@/lib/review/expert-document";
import { documentPage, saveDocumentAnswer } from "@/lib/review/expert-document-view";
import { expertLinkByToken } from "@/lib/review/expert-page";
import { setChecked } from "./checked";
import { confirmWords } from "./text-check";
import { editRequirement, joinRows, splitRow } from "./edit";
import { makeOneGate } from "./gate-group";
import { markGate } from "./gate-mark";
import { listFrame } from "./list-frame";
import { inDocumentOrder } from "./outline";
import { requirementsView } from "./requirements-view";
import { rowParts } from "./row-parts";
import { rowView } from "./row-view";

/** The acts after which a frame must be read again; every other act keeps it. */
const NEW_FRAME = new Set<string>([
  "requirement_add", "requirement_add_passage", "requirement_remove", "requirement_restore", "requirement_take_off_dropped", "requirement_take_off_dropped_undo",
  "requirement_join", "requirement_join_next", "requirement_join_undo", "requirement_split", "requirement_split_undo", "requirement_move", "requirement_move_undo",
  "rfp_read_again", "rfp_read_file",
  "requirement_set_kinds", "requirement_set_kinds_each", "requirement_set_kinds_undo", "requirement_set_levels", "requirement_set_categories",
  // A heading's or a question's words can move paths, places or twins.
  "requirement_edit",
  "destination_set", "destination_set_rows", "destination_set_rows_undo", "destinations_confirm", "destinations_confirm_undo", "destinations_read", "destinations_read_undo", "heading_print_set", "requirement_read_coverage",
]);

const RFPS: readonly AskRfp[] = ["DRAFT", "PLAN", "DECIDE", "TRIAGE"];
const gateway = { generate: () => Promise.reject(new Error("no model")), judge: () => Promise.reject(new Error("no model")), embed: () => Promise.reject(new Error("no model")) } as unknown as AiGateway;

let seeded: Buffer;
let fx: AskFixture;

beforeAll(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("ASK_ACTS", "on");
  vi.stubEnv("CRM_WRITE", "off");
  vi.stubEnv("EMAIL", "off");
  vi.stubEnv("EMBEDDINGS", "off");
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network")));
  vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
  const db = openDb(":memory:");
  fx = seedAskFixture(db, ASK_FIXTURE_NOW);
  seeded = db.$client.serialize();
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const copy = (): Db => (vi.setSystemTime(ASK_FIXTURE_NOW), openDb(":memory:", seeded));
const atButton = (): Principal => ({ person_id: fx.people.SA.person_id, actor_id: fx.people.SA.actor_id, role: fx.people.SA.role, via: "button", correlation_id: "split" });
const defs = (Object.values(REGISTRY) as unknown as ActionDef[]).slice().sort((a, b) => a.name.localeCompare(b.name));

/** The rows of the list built from `frame` and parts read now, for `ids` (all rows when none). */
function fromFrame(db: Db, rfp_id: string, frame: ReturnType<typeof listFrame>, ids?: ReadonlySet<string>) {
  const rows = inDocumentOrder(db, rfp_id).filter((r) => !ids || ids.has(r.requirement_id));
  const parts = rowParts(db, frame, rows);
  return rows.map((r) => rowView(frame, parts, r));
}

describe("the list split (E)", () => {
  it("a row read for a few rows is the row the full read shows", () => {
    const db = copy();
    for (const rfp of RFPS) {
      const rfp_id = fx.rfps[rfp];
      const full = requirementsView(db, rfp_id).rows;
      const frame = listFrame(db, rfp_id);
      const some = new Set(full.filter((_, i) => i % 3 === 0).map((r) => r.id));
      expect(fromFrame(db, rfp_id, frame, some)).toEqual(full.filter((r) => some.has(r.id)));
    }
  });

  it("after every act that leaves the outline alone, the old frame and fresh row parts give the fresh list", { timeout: 600_000 }, async () => {
    const differs: string[] = [];
    let ran = 0;
    const refused: string[] = [];
    for (const def of defs) {
      for (const rfp of RFPS) {
        const db = copy();
        const rfp_id = fx.rfps[rfp];
        const frame = listFrame(db, rfp_id);
        let input: unknown;
        try {
          input = fill(db, columns(db), z.toJSONSchema(def.input as z.ZodType, { unrepresentable: "any", io: "input" }) as Json, rfp_id, fx.people.W1.person_id);
        } catch {
          input = { rfp_id };
        }
        const result = await runAction(def, atButton(), input, { db, gateway }).catch(() => null);
        if ((result as { ok?: unknown } | null)?.ok !== true) {
          if (rfp === RFPS.at(-1)) refused.push(def.name);
          continue;
        }
        ran++;
        const fresh = requirementsView(db, rfp_id).rows;
        const same = JSON.stringify(fromFrame(db, rfp_id, frame)) === JSON.stringify(fresh);
        if (!same && !NEW_FRAME.has(def.name)) differs.push(`${def.name} (${rfp})`);
        break;
      }
    }
    // Acts the filled inputs cannot run go untested here; the count shows how many.
    console.info(`list split: ${ran} acts ran, ${refused.length} refused on every RFP and were not checked: ${refused.join(", ")}`);
    expect(ran).toBeGreaterThan(20);
    expect(differs).toEqual([]);
  });
});

const NOW = new Date("2026-11-06T02:00:00.000Z");

function cases() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Case RFP", issuer_name: "Case buyer", lifecycle_state: "drafting", opportunity_owner_id: "former.writer" }).returning().get().rfp_id;
  const expert = db.insert(people).values({ name: "Expert One", department: "HR" }).returning().get();
  const dept = db.insert(departments).values({ name: "Risk", key: "risk" }).returning().get();
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Terms.pdf", normalized_display_name: "Terms.pdf", storage_reference: "/tmp/t.pdf", captured_by: "test" }).returning().get().package_item_id;
  let n = 0;
  const row = (kind: string, text: string, scanned = false) => {
    const passage_id = `p${n}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: n, shape: kind === "heading" ? "heading" : "paragraph", text, label: null, page: 1, locator: "page 1", anchor: [], style: scanned ? { ocr: { source: "picture", confidence: 71, doubtful: ["Certifcate"] } } : {}, char_count: text.length } as never).run();
    return db.insert(requirements).values({ rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as never, mandatory_level: kind === "heading" ? "informational" : "mandatory", heading_level: kind === "heading" ? 1 : null, source_reference_ids: [], passage_ids: [passage_id] }).returning().get().requirement_id;
  };
  const head = row("heading", "Certificates. Select one:");
  const [a, b, c] = ["Certificate A under the name:", "Certificate B under the name:", "We are exempt from both."].map((t) => row("instruction", t));
  const risk = row("instruction", "Carry insurance of not less than $XXXX.");
  const words = row("instruction", "Provide a certificate of insurance.");
  const scan = row("instruction", "Provide the Certifcate of good standing.", true);
  const join1 = row("instruction", "Keep records for seven");
  const join2 = row("instruction", "years after the contract ends.");
  const split = row("instruction", "Name a manager. Name a deputy.");
  const ok = (r: { ok: boolean; message?: string }) => {
    if (!r.ok) throw new Error(r.message);
  };
  for (const id of [a, b, c]) ok(markGate(db, { rfp_id, requirement_id: id, actor_id: "former.writer" }));
  ok(markGate(db, { rfp_id, requirement_id: risk, actor_id: "former.writer", department_id: dept.department_id }));
  ok(makeOneGate(db, { rfp_id, requirement_ids: [a, b, c], actor_id: "former.writer" }));
  const sent = sendDocument(db, { rfp_id, target: { heading_requirement_id: head }, person_id: expert.person_id, actor_id: "former.writer", now: NOW, ask_kind: "confirm_only" });
  if (!sent.ok) throw new Error(sent.message);
  const token = sent.result.path!.replace(/^\/r\//, "");
  const doc = sent.result.document.expert_document_id;
  const page = documentPage(db, { rfp_id, person_id: expertLinkByToken(db, token)!.person_id }, token, doc)!;
  ok(saveDocumentAnswer(db, { token, expert_document_id: doc, sme_question_id: page.confirm!.sme_question_id, answer: "", verdict: "meets", gate_choices: { [a]: b }, now: NOW }));
  const edit = (id: string, text: string) => editRequirement(db, { rfp_id, requirement_id: id, actor_id: "former.writer", text, mandatory_level: "mandatory", kind: "instruction" });
  ok(edit(words, "Provide proof of insurance."));
  const made = db.select().from(requirements).where(eq(requirements.requirement_id, words)).get()!;
  const first = db.select({ event_id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.event_type, "requirement.edited"), eq(workflow_events.related_object_id, words))).orderBy(desc(workflow_events.sequence)).get()!;
  // The edit taken back, as Undo writes it.
  db.update(requirements).set({ requirement_text: "Provide a certificate of insurance." }).where(eq(requirements.requirement_id, words)).run();
  recordEvent(db, { rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: "former.writer", correlation_id: "u", related_object_type: "requirement", related_object_id: words, metadata: { changed: ["requirement_text"], before: { requirement_text: made.requirement_text }, after: { requirement_text: "Provide a certificate of insurance." }, reverses: first.event_id, reverses_type: "requirement.edited" } });
  ok(joinRows(db, { rfp_id, requirement_ids: [join1, join2], actor_id: "former.writer" }));
  ok(splitRow(db, { rfp_id, requirement_id: split, at: "Name a manager. ".length, first_kind: "instruction", second_kind: "instruction", actor_id: "former.writer" }));
  return { db, rfp_id, a, b, risk, words, scan, edit };
}

describe("the list split (E), case by case", () => {
  it("builds every case row from an old frame after acts that leave the outline alone", () => {
    const k = cases();
    const frame = listFrame(k.db, k.rfp_id);
    const fresh = () => requirementsView(k.db, k.rfp_id).rows;
    const check = () => {
      const all = fresh();
      expect(fromFrame(k.db, k.rfp_id, frame)).toEqual(all);
      const some = new Set([k.a, k.b, k.risk, k.words, k.scan]);
      expect(fromFrame(k.db, k.rfp_id, frame, some)).toEqual(all.filter((r) => some.has(r.id)));
    };
    check();
    // Each case is there to compare.
    const by = new Map(fresh().map((r) => [r.id, r] as const));
    expect(by.get(k.a)?.gate).toMatchObject({ disposition: "pass", by_experts: true, chosen: "Certificate B under the name:" });
    expect(by.get(k.b)?.gate?.choice_of?.id).toBe(k.a);
    expect(by.get(k.risk)?.gate?.group?.name).toBe("Risk");
    expect(by.get(k.scan)?.scan).toMatchObject({ source: "picture", open: true });
    expect(by.get(k.words)?.words).toBeNull();
    const at = (id: string) => k.db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;
    setChecked(k.db, { actor_id: "former.writer", correlation_id: "t", via: "button" }, at(k.scan), true);
    check();
    expect(confirmWords(k.db, { rfp_id: k.rfp_id, requirement_ids: [k.scan], actor_id: "former.writer" }).ok).toBe(true);
    check();
    expect(fresh().find((r) => r.id === k.scan)?.scan?.open).toBe(false);
    expect(k.edit(k.risk, "Carry insurance of not less than $1,000,000.").ok).toBe(true);
    check();
    expect(fresh().find((r) => r.id === k.risk)?.words?.times).toBe(1);
  });
});
