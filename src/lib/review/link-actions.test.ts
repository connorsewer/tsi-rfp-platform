import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, TOKEN_KEYS, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

// WO-ask step 2 (S2e-3): review links, defined once. Ask may act here (ASK_ACTS on top of ASK and CSP=enforce).
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const BUTTON: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "button", correlation_id: "b-1" };
const ASK: Principal = { ...BUTTON, via: "ask", correlation_id: "ask.joanna.neal.t1" };

function setup() {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joanna", name: "Joanna Neal" },
      { person_id: "p-xena", name: "Xena Park" },
      { person_id: "p-neil", name: "Neil Brooks" },
    ])
    .run();
  const rfp = (name: string) => db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const rfp_id = rfp("WR Berkley RFP");
  const other = rfp("Another RFP");
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Describe uptime.", normalized_requirement: "uptime", category: "other", source_label: "3.2" }).returning().get();
  const answer = db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "TSI runs at 99.9%.", status: "drafted" }).returning().get();
  const entry = (title: string, owner_id: string | null) =>
    db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: title, content_hash: title, trust_status: "approved_trusted", origin: "document_library", owner_id, metadata: {} }).returning().get().content_item_id;
  const soc2 = entry("SOC 2 report summary", "p-xena");
  const uptime = entry("Uptime statement", "p-neil");
  const orphan = entry("Disaster recovery", null);
  return { db, rfp_id, other, answer, soc2, uptime, orphan };
}

const act = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

/** Every string in a result, at any depth, with the key it sits under. */
function strings(value: unknown, key = ""): { key: string; text: string }[] {
  if (typeof value === "string") return [{ key, text: value }];
  if (Array.isArray(value)) return value.flatMap((v) => strings(v, key));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => strings(v, k));
  return [];
}
const keysOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(keysOf) : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]) : [];

/** Each link act at the button, with what it was given. */
const RUNS = (s: ReturnType<typeof setup>) =>
  [
    ["review_link_create", { rfp_id: s.rfp_id, response_item_id: s.answer.response_item_id, reviewer_person_id: "p-xena", requested_action: "Check the figure.", due_at: null }],
    ["review_link_send_entries", { rfp_id: s.rfp_id, content_item_ids: [s.soc2, s.uptime], reviewer_person_id: "p-xena", due_at: "2026-10-20", note: "Still true?" }],
    ["review_link_send_to_owners", { rfp_id: s.rfp_id, content_item_ids: [s.soc2, s.uptime, s.orphan], fallback_person_id: null, due_at: null, note: "Still true?" }],
  ] as const;

describe("the review links' token path (S2e-3, H4a)", () => {
  it("makes every review-link act and every fact attestation a confirm act, which Ask never takes", () => {
    for (const name of ["review_link_create", "review_link_send_entries", "review_link_send_to_owners", "review_link_withdraw", "fact_confirm", "fact_change_value", "fact_adopt_proposal"] as const)
      expect(REGISTRY[name].class, name).toBe("confirm");
  });

  it("carries each token only under a key Ask never reads, and never the raw token", async () => {
    const s = setup();
    for (const [name, input] of RUNS(s)) {
      const result = await runAction(act(name), BUTTON, input, { db: s.db });
      expect(result, name).toMatchObject({ ok: true });
      expect(keysOf(result), name).not.toContain("token");
      const found = strings(result);
      const tokens = found.filter((f) => f.text.startsWith("/r/")).map((f) => f.text.slice(3));
      expect(tokens.length, `${name} returns its links to the button`).toBeGreaterThan(0);
      // Every path sits under path, links or packets; nothing else names one, or its token.
      const outside = strings(Object.fromEntries(Object.entries(result as object).filter(([k]) => !(TOKEN_KEYS as readonly string[]).includes(k))));
      for (const f of outside) {
        expect(f.text, `${name}.${f.key}`).not.toContain("/r/");
        for (const t of tokens) expect(f.text, `${name}.${f.key}`).not.toContain(t);
      }
    }
  });

  it("gives Ask none of them, whoever presses", async () => {
    const s = setup();
    for (const [name, input] of RUNS(s)) {
      const result = await runAction(act(name), ASK, input, { db: s.db });
      expect(result, name).toMatchObject({ ok: true });
      expect(JSON.stringify(result), name).not.toContain("/r/");
      for (const key of TOKEN_KEYS) expect(result, name).not.toHaveProperty(key);
    }
  });
});

describe("the review-link acts", () => {
  it("make one link per entry, or one per owner, and say who was left out", async () => {
    const s = setup();
    expect(await runAction(act("review_link_send_entries"), BUTTON, RUNS(s)[1][1], { db: s.db })).toMatchObject({ ok: true, message: "2 items sent for review. Nothing was emailed.", failed: [] });
    const owners = (await runAction(act("review_link_send_to_owners"), BUTTON, RUNS(s)[2][1], { db: s.db })) as { ok: boolean; message: string; packets: { reviewer: string; count: number }[] };
    expect(owners).toMatchObject({ ok: true, message: "2 entries to 2 owners, one link each. Nothing was emailed. 1 with no owner was left out." });
    expect(owners.packets.map(({ reviewer, count }) => ({ reviewer, count })).sort((a, b) => a.reviewer.localeCompare(b.reviewer))).toEqual([
      { reviewer: "Neil Brooks", count: 1 },
      { reviewer: "Xena Park", count: 1 },
    ]);
    expect(s.db.select().from(S.review_requests).all()).toHaveLength(4);
  });

  it("refuse with the page's own sentences, at the button as before", async () => {
    const s = setup();
    expect(await runAction(act("review_link_send_entries"), BUTTON, { rfp_id: s.rfp_id, content_item_ids: [], reviewer_person_id: "p-xena", due_at: null, note: "x" }, { db: s.db })).toMatchObject({ ok: false, message: "Select items to send." });
    expect(await runAction(act("review_link_send_entries"), BUTTON, { rfp_id: s.rfp_id, content_item_ids: [s.soc2], reviewer_person_id: "", due_at: null, note: "x" }, { db: s.db })).toMatchObject({ ok: false, message: "Choose a reviewer." });
    expect(await runAction(act("review_link_send_entries"), BUTTON, { rfp_id: s.rfp_id, content_item_ids: [s.soc2], reviewer_person_id: "p-xena", due_at: null, note: " " }, { db: s.db })).toMatchObject({ ok: false, message: "Say what the reviewer should check." });
    expect(await runAction(act("review_link_send_to_owners"), BUTTON, { rfp_id: s.rfp_id, content_item_ids: [s.orphan], fallback_person_id: null, due_at: null, note: "x" }, { db: s.db })).toMatchObject({ ok: false, message: "None of these has an owner. Choose someone to send them to." });
  });

  it("make and withdraw a link only on the RFP the answer and the link belong to", async () => {
    const s = setup();
    expect(await runAction(act("review_link_create"), BUTTON, { ...RUNS(s)[0][1], rfp_id: s.other }, { db: s.db })).toMatchObject({ ok: false, message: "No such answer on this RFP." });
    expect(await runAction(act("review_link_create"), BUTTON, RUNS(s)[0][1], { db: s.db })).toMatchObject({ ok: true, message: "Link made. Nothing was sent.", emailed_to: null });
    const link = s.db.select().from(S.review_requests).get()!;
    expect(await runAction(act("review_link_withdraw"), BUTTON, { rfp_id: s.other, review_id: link.review_id }, { db: s.db })).toMatchObject({ ok: false, message: "Only an open link on this RFP can be withdrawn." });
    expect(await runAction(act("review_link_withdraw"), BUTTON, { rfp_id: s.rfp_id, review_id: link.review_id }, { db: s.db })).toMatchObject({ ok: true, message: "Link withdrawn. It no longer opens." });
    expect(s.db.select().from(S.review_requests).where(eq(S.review_requests.review_id, link.review_id)).get()).toMatchObject({ status: "revoked", revoked_by: "joanna.neal" });
  });

  it("draw a card that names who gets what, and how", async () => {
    const s = setup();
    const ctx = { db: s.db as Db, principal: ASK };
    expect(await act("review_link_create").preview!(RUNS(s)[0][1], ctx)).toMatchObject({ says: "Make a review link for Xena Park to 3.2's answer, version 1, to paste" });
    expect(await act("review_link_send_to_owners").preview!(RUNS(s)[2][1], ctx)).toMatchObject({ says: "Send 2 entries to 2 owners for review, one link each, to paste", shows: { left_out: 1 } });
  });
});
