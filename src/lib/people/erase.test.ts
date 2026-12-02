import { clearFixturePeople } from "@/test/people";
import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { verifyChain } from "@/lib/domain/event-chain";
import { acceptInvite, firstSuperAdmin, invite, sessionPerson } from "@/lib/auth/accounts";
import { createAgentKey } from "@/lib/agent/keys";
import { ENDED_BY_ERASURE } from "@/lib/ask/store";
import { once } from "@/lib/actions/calls";
import type { Principal } from "@/lib/actions/principal";
import { actorName } from "@/lib/shell/people";
import { ACTOR_COLUMNS, NOT_ACTOR_COLUMNS, erasePerson, eraseBlockers } from "./erase";
import { swapJson, swapText } from "./words";
import { reapplyLibraryDeletes } from "@/lib/library/delete";

const NOW = new Date("2026-10-09T15:00:00Z");
const PASSWORD = "correct horse battery staple";

function seed(early?: (db: Db) => void) {
  const db = openDb(":memory:");
  // The no-trace check reads every row: the fixture people (an Alex Chen among them) would match.
  clearFixturePeople(db);
  early?.(db);
  const nikki = db.insert(S.people).values({ name: "Nikki Parker", email: "nikki.parker@tsico.com" }).returning().get();
  firstSuperAdmin(db, { name: "Nikki Parker", email: "nikki.parker@tsico.com", password: PASSWORD }, NOW);
  const maya = db.insert(S.people).values({ name: "Maya Chen", email: "maya.chen@tsico.com", phone: "555-010-2030", title: "Writer", department: "Proposals" }).returning().get();
  const invited = invite(db, { person_id: maya.person_id, role: "writer", actor_id: "nikki.parker" }, NOW);
  const session = acceptInvite(db, { token: invited.token!, password: PASSWORD }, NOW).session!;
  return { db, nikki, maya, session, actor: "maya.chen" };
}

function event(db: Db, actor_id: string, metadata: Record<string, unknown>, extra: Partial<Parameters<typeof recordEvent>[1]> = {}) {
  return recordEvent(db, { correlation_id: "c", rfp_id: null, actor_type: "user", actor_id, event_type: "person.updated", related_object_type: "person", related_object_id: "x", metadata, ...extra });
}

function askTurn(db: Db, actor: string, person_id: string, text: string, status: "done" | "needs_you" = "done") {
  const conversation = db.insert(S.ask_conversations).values({ person_id, actor_id: actor, scope: "across", title: text }).returning().get();
  const turn_id = `ask.${actor}.${crypto.randomUUID()}`;
  db.insert(S.ask_turns).values({ turn_id, conversation_id: conversation.conversation_id, ordinal: 0, actor_id: actor, status, tier: "reasoning", context: { route: "/today", selection: text } }).run();
  db.insert(S.ask_parts).values({ turn_id, role: "user", step: 0, ordinal: 0, part: { type: "text", text } }).run();
  return { conversation, turn_id };
}

describe("words", () => {
  it("takes a full name out case-insensitively, a one-word name only in its own case, and ids only as whole tokens", () => {
    const swaps = [
      { from: "Maya Chen", to: "Former colleague 1a2b", kind: "name" as const },
      { from: "Will", to: "Former colleague 3c4d", kind: "name" as const },
      { from: "maya.chen", to: "former.1a2b", kind: "id" as const },
      { from: "maya.chen@tsico.com", to: "Former colleague 1a2b", kind: "email" as const },
    ];
    expect(swapText("Ask MAYA CHEN, or Maya Chenoweth.", swaps)).toBe("Ask Former colleague 1a2b, or Maya Chenoweth.");
    expect(swapText("Will said it will ship.", swaps)).toBe("Former colleague 3c4d said it will ship.");
    expect(swapText("by maya.chen; turn ask.maya.chen.42; mail maya.chen@tsico.com.", swaps)).toBe("by former.1a2b; turn ask.maya.chen.42; mail Former colleague 1a2b.");
    const turns = [...swaps, { from: "ask.maya.chen", to: "ask.former.1a2b", kind: "ask" as const }];
    expect(swapText("ask.maya.chen.42 undo.ask.maya.chen.42 ask.maya.chen2.42 task.maya.chen.42", turns)).toBe("ask.former.1a2b.42 undo.ask.former.1a2b.42 ask.maya.chen2.42 task.maya.chen.42");
  });

  it("keeps JSON only when it still parses, and says when nothing matched", () => {
    const swaps = [{ from: 'Ann "Ace" Lee', to: "Former colleague 9f9f", kind: "name" as const }];
    expect(swapJson(JSON.stringify({ who: 'Ann "Ace" Lee' }), swaps)).toBe(JSON.stringify({ who: "Former colleague 9f9f" }));
    expect(swapJson(JSON.stringify({ who: "someone" }), swaps)).toBeNull();
  });
});

describe("actor columns", () => {
  it("lists every column whose name says it may hold an actor id", () => {
    const listed = new Set([...ACTOR_COLUMNS, ...NOT_ACTOR_COLUMNS].map(([t, c]) => `${t}.${c}`));
    const missing: string[] = [];
    for (const v of Object.values(S)) {
      if (!(v instanceof SQLiteTable)) continue;
      const { name, columns } = getTableConfig(v);
      for (const c of columns) {
        if (!/(^|_)(actor_id|spend_owner|approver_id|on_behalf_of)$|_by$|owner_id$|lead_id$/.test(c.name)) continue;
        if (!listed.has(`${name}.${c.name}`)) missing.push(`${name}.${c.name}`);
      }
    }
    expect(missing).toEqual([]);
    // Every listed column exists, so a rename can't leave a silent no-op behind.
    const all = new Set(Object.values(S).flatMap((v) => (v instanceof SQLiteTable ? getTableConfig(v).columns.map((c) => `${getTableConfig(v).name}.${c.name}`) : [])));
    expect(ACTOR_COLUMNS.map(([t, c]) => `${t}.${c}`).filter((k) => !all.has(k))).toEqual([]);
  });
});

describe("erasePerson", () => {
  it("rewrites what they did under a former colleague id, takes their words out, and lists every event it changed", async () => {
    const { db, maya, session, actor } = seed();
    const before = event(db, "nikki.parker", { name: "Maya Chen", email: "maya.chen@tsico.com", phone: "555-010-2030" }, { reason: "Maya Chen joined" });
    const made = createAgentKey(db, { name: "Maya laptop", on_behalf_of: actor, lanes: ["read"], daily_cap_usd: 1, days: 30, created_by: actor }, NOW);
    const key = made.ok ? made.row : null;
    const asked = askTurn(db, actor, maya.person_id, "Draft this for Maya Chen");
    const theirs = event(db, actor, { note: "edited a section", turn_id: asked.turn_id }, { correlation_id: asked.turn_id });
    const undone = event(db, actor, { undoes_turn: asked.turn_id }, { correlation_id: `undo.${asked.turn_id}` });
    db.insert(S.action_calls).values({ idempotency_key: `${asked.turn_id}:1`, action: "edit_section", actor_id: actor, correlation_id: asked.turn_id, result: { by: actor } }).run();
    db.insert(S.ai_runs).values({ correlation_id: asked.turn_id, task_id: "draft", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok", output: { text: "Reviewed by Maya Chen." }, spend_owner: actor }).run();
    db.insert(S.proposed_changes).values({ rfp_id: null, source: "chat", batch_id: asked.turn_id, target_type: "content_item", target_id: "x", base_version: 1, base_text: "a", current_version: 1, proposed_text: "b", reason: "Maya Chen asked", created_by: actor }).run();
    // A resume about them on the People shelf, and an intake whose AI routing names them.
    const resume = db.insert(S.content_items).values({ title: "Maya Chen resume", content_type: "attachment", content_text_or_reference: "Maya Chen, proposal writer.", content_hash: "r1", origin: "document_library", origin_ref: "people/maya-chen-resume.pdf", trust_status: "approved_trusted", metadata: { doc_type: "resume", person: "Maya Chen" } }).returning().get();
    db.insert(S.content_item_versions).values({ content_item_id: resume.content_item_id, version: 1, title: resume.title, body: "Maya Chen, proposal writer.", content_hash: "r1", actor_id: actor, via: "import" } as typeof S.content_item_versions.$inferInsert).run();
    const other = db.insert(S.content_items).values({ title: "Neil Brooks resume", content_type: "attachment", content_text_or_reference: "Neil Brooks.", content_hash: "r2", origin: "document_library", metadata: { doc_type: "resume", person: "Neil Brooks" } }).returning().get();
    db.insert(S.intake_events).values({ source_channel: "shared_mailbox", subject_line: "RFP for Maya Chen", recommendation_rationale: "Maya Chen owns pricing." }).run();
    // A writer's word that names her, given by her and by someone else (D-591).
    const wordRfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Words", issuer_name: "County of Testing", lifecycle_state: "drafting" }).returning().get();
    db.insert(S.writer_words).values({ rfp_id: wordRfp.rfp_id, requirement_id: "r1", actor_id: actor, words: "Maya Chen signs these.", via: "ask" }).run();
    db.insert(S.writer_words).values({ rfp_id: wordRfp.rfp_id, requirement_id: "r1", actor_id: "nikki.parker", words: "Ask maya.chen@tsico.com first.", via: "page", taken_back_by: actor, taken_back_at: NOW.toISOString() }).run();
    const waiting = askTurn(db, "nikki.parker", "nikki", "Should Maya Chen review it?", "needs_you");
    const untouchedEvent = event(db, "nikki.parker", { note: "nothing about anyone" });
    const untouched = askTurn(db, "nikki.parker", "nikki", "What is due this week?");
    const othersBefore = db.all(sql`select * from ask_turns where turn_id = ${untouched.turn_id}`).concat(db.all(sql`select * from ask_parts where turn_id = ${untouched.turn_id}`));
    const eventsBefore = new Map(db.select().from(S.workflow_events).all().map((e) => [e.sequence, JSON.stringify(e)] as const));

    // An Inbox match stored with an entry's words that name her.
    db.run(sql`insert into held_matches (name, key, stamp, match, put_at) values ('inbox@1', 'k', 's', '{"body":"Maya Chen leads the team."}', 0)`);
    const r = erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: "maya chen" }, NOW, null);
    expect(r).toMatchObject({ ok: true });
    const placeholder = r.ok ? r.placeholder : "";
    const suffix = maya.person_id.slice(0, 4);
    const former = `former.${suffix}`;
    expect(placeholder).toBe(`Former colleague ${suffix}`);

    expect(db.select().from(S.people).where(eq(S.people.person_id, maya.person_id)).get()).toMatchObject({ name: placeholder, email: null, phone: null, title: null, department: null });
    const account = db.select().from(S.accounts).where(eq(S.accounts.person_id, maya.person_id)).get()!;
    expect(account).toMatchObject({ actor_id: former, password_hash: null, invite_hash: null });
    expect(account.turned_off_at).not.toBeNull();
    expect(sessionPerson(db, session, NOW)).toBeNull();
    expect(db.select().from(S.sessions).where(eq(S.sessions.person_id, maya.person_id)).all()).toEqual([]);
    const k = db.select().from(S.agent_keys).where(eq(S.agent_keys.key_id, key!.key_id)).get()!;
    expect(k).toMatchObject({ on_behalf_of: former, name: `former-${suffix}-key-1` });
    expect(k.revoked_at).not.toBeNull();

    const row = (seq: number) => db.select().from(S.workflow_events).where(eq(S.workflow_events.sequence, seq)).get()!;
    expect(row(before.sequence)).toMatchObject({ actor_id: "nikki.parker", reason: `${placeholder} joined`, metadata: { name: placeholder, email: placeholder, phone: placeholder } });
    // A turn id keeps its uuid and takes the former id, everywhere it was filed, so a turn's events, runs and kept calls still meet.
    const turn = asked.turn_id.replace(`ask.${actor}.`, `ask.${former}.`);
    expect(row(theirs.sequence)).toMatchObject({ actor_id: former, correlation_id: turn, metadata: { turn_id: turn } });
    expect(row(undone.sequence)).toMatchObject({ correlation_id: `undo.${turn}`, metadata: { undoes_turn: turn } });
    // What Undo reads: the events this turn wrote, by actor and the turn on each (undo.ts turnEvents).
    const turnEvents = (actor_id: string, turn_id: string) => db.all<{ sequence: number }>(sql`select sequence from workflow_events where actor_id = ${actor_id} and json_extract(metadata, '$.turn_id') = ${turn_id}`).map((e) => e.sequence);
    expect(turnEvents(former, turn)).toEqual([theirs.sequence]);
    expect(turnEvents(actor, asked.turn_id)).toEqual([]);
    expect(db.select().from(S.ai_runs).get()).toMatchObject({ correlation_id: turn, spend_owner: former, output: { text: `Reviewed by ${placeholder}.` } });
    expect(db.select().from(S.proposed_changes).get()).toMatchObject({ batch_id: turn, reason: `${placeholder} asked` });
    // once() still finds the kept call under the new turn id, and runs nothing again.
    const kept = await once(db, { key: `${turn}:1`, action: "edit_section", principal: { actor_id: former } as Principal }, async () => {
      throw new Error("ran again");
    });
    expect(kept).toEqual({ by: former });

    // The person.erased tombstone lists exactly the event rows that changed, and names nobody.
    const erased = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "person.erased")).get()!;
    expect(erased).toMatchObject({ actor_id: "nikki.parker", related_object_id: maya.person_id });
    const touched = (erased.metadata as { touched: Array<{ sequence: number }> }).touched.map((t) => t.sequence);
    const changed = db.select().from(S.workflow_events).all().filter((e) => eventsBefore.has(e.sequence) && eventsBefore.get(e.sequence) !== JSON.stringify(e)).map((e) => e.sequence);
    expect(touched.filter((s) => eventsBefore.has(s))).toEqual(changed);
    expect(changed).toEqual(expect.arrayContaining([before.sequence, theirs.sequence, undone.sequence]));

    // Their own Ask is gone; someone else's turn that named them while waiting on its person ends; any other turn is untouched.
    expect(db.select().from(S.ask_conversations).where(eq(S.ask_conversations.person_id, maya.person_id)).all()).toEqual([]);
    expect(db.select().from(S.ask_turns).where(eq(S.ask_turns.actor_id, former)).all()).toEqual([]);
    expect(db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, waiting.turn_id)).get()).toMatchObject({ status: "stopped", note: ENDED_BY_ERASURE });
    expect(db.select().from(S.ask_parts).where(eq(S.ask_parts.turn_id, waiting.turn_id)).get()!.part).toEqual({ type: "text", text: `Should ${placeholder} review it?` });
    expect(db.all(sql`select * from ask_turns where turn_id = ${untouched.turn_id}`).concat(db.all(sql`select * from ask_parts where turn_id = ${untouched.turn_id}`))).toEqual(othersBefore);
    expect(db.all(sql`pragma foreign_key_check`)).toEqual([]);
    expect(db.select().from(S.content_items).all().map((c) => c.content_item_id)).toEqual([other.content_item_id]);
    // A re-import of the same export row comes back out, matched by the digest the erasure kept.
    const back = db.insert(S.content_items).values({ title: "Resume", content_type: "attachment", content_text_or_reference: "x", content_hash: "r3", origin: "document_library", origin_ref: "people/maya-chen-resume.pdf" }).returning().get();
    expect(reapplyLibraryDeletes(db)).toBe(1);
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, back.content_item_id)).get()).toBeUndefined();
    expect(db.select().from(S.intake_events).get()).toMatchObject({ subject_line: `RFP for ${placeholder}`, recommendation_rationale: `${placeholder} owns pricing.` });
    expect(db.select({ actor: S.writer_words.actor_id, words: S.writer_words.words, by: S.writer_words.taken_back_by }).from(S.writer_words).all()).toEqual([
      { actor: former, words: `${placeholder} signs these.`, by: null },
      { actor: "nikki.parker", words: `Ask ${placeholder} first.`, by: former },
    ]);

    // No trace: no table and no column anywhere holds their name, email, phone, old id or old turn ids.
    const named: string[] = [];
    for (const { name } of db.all<{ name: string }>(sql`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'`))
      for (const r of db.all<Record<string, unknown>>(sql`select * from ${sql.identifier(name)}`)) if (/maya|chen|555-010-2030/i.test(JSON.stringify(r))) named.push(`${name}: ${JSON.stringify(r).slice(0, 160)}`);
    expect(named).toEqual([]);

    expect(actorName(former)).toBe("Former colleague");
    expect(erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: placeholder }, NOW)).toMatchObject({ ok: false, message: "They are already erased." });

    // The rows it rewrote keep their stored hashes, the tombstone lists them, and the chain holds.
    const stored = new Map(db.select().from(S.workflow_events).all().map((e) => [e.sequence, e.hash]));
    for (const t of (erased.metadata as { touched: Array<{ sequence: number; hash: string }> }).touched) expect(t.hash).toBe(stored.get(t.sequence));
    expect(verifyChain(db)).toMatchObject({ ok: true, broken: null });
    expect(db.select().from(S.declared_change).all()).toEqual([]);
    // An edit no erasure lists still breaks it.
    expect(() => db.update(S.workflow_events).set({ reason: "edited" }).where(eq(S.workflow_events.sequence, untouchedEvent.sequence)).run()).toThrow(/append-only/);
    db.run(sql`drop trigger workflow_events_no_update`);
    db.update(S.workflow_events).set({ reason: "edited" }).where(eq(S.workflow_events.sequence, untouchedEvent.sequence)).run();
    expect(verifyChain(db).broken).toEqual({ sequence: untouchedEvent.sequence, problem: expect.stringMatching(/changed after it was written/) });
  });

  it("refuses without the typed name, for yourself, and for the last super admin", () => {
    const { db, nikki, maya } = seed();
    expect(erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: "Maya" }, NOW)).toMatchObject({ ok: false, message: "Type Maya Chen exactly as it shows to confirm." });
    expect(erasePerson(db, { person_id: nikki.person_id, actor_id: "nikki.parker", confirm: "Nikki Parker" }, NOW)).toMatchObject({ ok: false, message: "You cannot erase yourself. Ask another super admin." });
    expect(eraseBlockers(db, nikki.person_id, NOW).map((b) => b.text)).toEqual(["They are the only super admin who can sign in. Make someone else a super admin first."]);
  });

  it("refuses while they own open work, and names each piece with where to hand it over", () => {
    const { db, maya, actor } = seed();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Prairie RFP", issuer_name: "Prairie", lifecycle_state: "drafting", rfp_lead_id: maya.person_id }).returning().get();
    const closed = db.insert(S.rfp_opportunities).values({ rfp_name: "Old RFP", issuer_name: "Old", lifecycle_state: "won_closed", rfp_lead_id: maya.person_id }).returning().get();
    db.insert(S.domain_owners).values({ person_id: maya.person_id, domain: "pricing", role_type: "primary" }).run();
    const r = erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: "Maya Chen" }, NOW);
    expect(r).toMatchObject({ ok: false, message: "Maya Chen still has open work. Hand it over first." });
    expect(!r.ok && r.blockers).toEqual([
      { text: "Lead on Prairie RFP", href: `/rfps/${rfp.rfp_id}` },
      { text: "1 subject area they cover. Mark them as left first.", href: "/people" },
    ]);
    expect(JSON.stringify(r)).not.toContain(closed.rfp_id);
    // Nothing changed.
    expect(db.select().from(S.people).where(eq(S.people.person_id, maya.person_id)).get()!.name).toBe("Maya Chen");
    expect(db.select().from(S.accounts).where(eq(S.accounts.person_id, maya.person_id)).get()!.actor_id).toBe(actor);
  });

  it("waits while Signet is still answering them", () => {
    const { db, maya, actor } = seed();
    const t = askTurn(db, actor, maya.person_id, "Still going");
    db.update(S.ask_turns).set({ status: "running" }).where(eq(S.ask_turns.turn_id, t.turn_id)).run();
    expect(eraseBlockers(db, maya.person_id, NOW)).toEqual([{ text: "Signet is still answering them. Try again once it finishes.", href: null }]);
  });

  it("refuses when the app records its own work under the same id", () => {
    // Written before maya.chen was anyone's sign-in id, so the record holds it as the app's own (D-447).
    const { db, maya } = seed((early) => event(early, "maya.chen", {}, { actor_type: "system" }));
    expect(erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: "Maya Chen" }, NOW)).toMatchObject({ ok: false });
  });

  it("stops every expert link of theirs, their own and an older one for an RFP", () => {
    const { db } = seed();
    const expert = db.insert(S.people).values({ name: "Mike Morris" }).returning().get();
    const until = new Date(NOW.getTime() + 7 * 86_400_000).toISOString();
    db.insert(S.expert_pages).values({ token_hash: "page-hash", person_id: expert.person_id, created_by: "nikki.parker", created_at: NOW.toISOString(), expires_at: until }).run();
    db.insert(S.expert_desks).values({ token_hash: "desk-hash", rfp_id: "rfp-1", person_id: expert.person_id, created_by: "nikki.parker", expires_at: until }).run();
    expect(erasePerson(db, { person_id: expert.person_id, actor_id: "nikki.parker", confirm: "Mike Morris" }, NOW, null)).toMatchObject({ ok: true });
    expect(db.select({ s: S.expert_pages.status }).from(S.expert_pages).all()).toEqual([{ s: "revoked" }]);
    expect(db.select({ s: S.expert_desks.status }).from(S.expert_desks).all()).toEqual([{ s: "revoked" }]);
  });

  it("erases someone who never had an account", () => {
    const { db } = seed();
    const expert = db.insert(S.people).values({ name: "Shivam Raykhere", email: "shivam@tsico.com" }).returning().get();
    const named = event(db, "nikki.parker", { name: "Shivam Raykhere" });
    expect(erasePerson(db, { person_id: expert.person_id, actor_id: "nikki.parker", confirm: "Shivam Raykhere" }, NOW)).toMatchObject({ ok: true });
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.sequence, named.sequence)).get()!.metadata).toEqual({ name: `Former colleague ${expert.person_id.slice(0, 4)}` });
  });
});
