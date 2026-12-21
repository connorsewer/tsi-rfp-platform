/**
 * Live-size data beside the UI fixture, for the speed sweep: about 600 Library entries, four large
 * RFPs whose approved answers make about 1,500 From RFPs suggestions (one with 750 questions, like
 * PECO), and a long Ask conversation. Run after the fixture seed (FIXTURE_SEED_EXTRA).
 */
import { openDb } from "@/lib/domain/db";
import { content_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { endTurn, openConversation, saveStep, startTurn } from "@/lib/ask/store";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

const db = openDb(process.env.DATABASE_PATH!);

const TOPICS = ["multi-factor authentication", "disaster recovery testing", "call center hours", "data retention", "skip tracing", "payment plans", "complaint handling", "agent training", "encryption at rest", "vendor oversight", "dispute resolution", "credit reporting", "litigation referral", "quality assurance", "reporting cadence", "account placement", "secure file transfer", "background checks", "business continuity", "client onboarding"];
const words = (i: number, n: number) => Array.from({ length: n }, (_, k) => ["our", "team", "reviews", "each", "account", "within", "two", "business", "days", "and", "records", "every", "contact", "in", "the", "system", "of", "record"][(i * 7 + k * 3) % 18]).join(" ");
const answerText = (i: number) => `For ${TOPICS[i % TOPICS.length]}, ${words(i, 40)}. We confirm it in writing ${i % 5} times a year and report it to the client. ${words(i + 3, 30)}.`;

db.transaction((tx) => {
  for (let i = 0; i < 600; i++) {
    const text = `${answerText(i)} Entry ${i}.`;
    tx.insert(content_items)
      .values({ title: `How do you handle ${TOPICS[i % TOPICS.length]} (${i})?`, content_type: "atomic_answer", content_text_or_reference: text, content_hash: contentHash(`scale-${i}`, text), origin: "responsive_export", trust_status: "approved_trusted", domain_tags: ["information_security"] })
      .run();
  }
  const sizes = [750, 250, 250, 250];
  sizes.forEach((size, r) => {
    const rfp = tx
      .insert(rfp_opportunities)
      .values({ rfp_name: `Scale RFP ${r + 1} collections services`, issuer_name: `Scale County ${r + 1}`, line_of_business: "ARM", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + (10 + r) * 86_400_000).toISOString() })
      .returning()
      .get();
    for (let i = 0; i < size; i++) {
      const text = `Describe how you handle ${TOPICS[i % TOPICS.length]} for item ${i}.`;
      const req = tx.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security", source_label: `${Math.floor(i / 20) + 1}.${(i % 20) + 1}` }).returning().get();
      tx.insert(response_items)
        .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: `${answerText(i + r * 1000)} Item ${r}-${i}.`, status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: "2026-11-20T15:00:00Z" })
        .run();
    }
  });
});
ensureFts(db);
reindexAll(db);

const principal = { person_id: DEMO_ACTOR_ID, actor_id: DEMO_ACTOR_ID, role: "super_admin" as const, via: "ask" as const, correlation_id: `ask.${DEMO_ACTOR_ID}` };
const opened = openConversation(db, principal as never, { scope: "across", title: "Long conversation for the speed sweep" });
if (!opened.ok) throw new Error("conversation refused");
for (let t = 0; t < 40; t++) {
  const started = startTurn(db, principal as never, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: `Question ${t}: what do we say about ${TOPICS[t % TOPICS.length]}?` }] as never, tier: "fast" as never });
  if (!started.ok) throw new Error("turn refused");
  const body = Array.from({ length: 6 }, (_, p) => `${p === 0 ? "## Answer\n\n" : ""}${answerText(t * 10 + p)}\n\n- ${words(t + p, 12)}\n- ${words(t + p + 1, 10)}`).join("\n\n");
  saveStep(db, started.turn_id, 1, [{ type: "text", text: body }] as never);
  endTurn(db, started.turn_id, "done" as never);
}
console.log("Seeded the scale data: 600 entries, 1,500 approved answers over 4 RFPs, a 40-turn Ask conversation.");
