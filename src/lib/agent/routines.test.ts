import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { deliverDue, isPrivateAddress, postJson, routineText, type Poster } from "./deliver";
import { createAgentKey, revokeAgentKey } from "./keys";
import { AGENT_PLAYBOOK, AGENT_REQUEST_KIND } from "@/lib/domain/enums";
import { READ_OPS } from "./ops";
import { OPS } from "./registry";
import { instructionsOf, PLAYBOOKS } from "./playbooks";
import { actOps, KEPT_OPS } from "./acts";
import { LANES } from "./registry";
import { fileRequest, decideRequest } from "./requests";
import { nextFireAt, runRoutines, sendTest, setHook, setRoutine, type WakePayload } from "./routines";

const env = { NODE_ENV: "test", APP_URL: "https://rfx.example.com" };
const ROUTINE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCdef/fire";
const ROUTINE_TOKEN = "sk-ant-oat01-" + "x".repeat(40);

function setup(name = "connor-claude") {
  const db = openDb(":memory:");
  const made = createAgentKey(db, {
    name,
    on_behalf_of: "nikki.parker",
    lanes: ["propose", "ask"],
    daily_cap_usd: 1,
    days: 7,
    created_by: "nikki.parker",
  });
  if (!made.ok) throw new Error(made.error);
  return { db, key: made.row };
}

function logEvent(db: Db, event_type: (typeof S.workflow_events.$inferInsert)["event_type"], extra: Partial<typeof S.workflow_events.$inferInsert> = {}) {
  db.insert(S.workflow_events)
    .values({
      correlation_id: "t",
      event_type,
      actor_type: "user",
      actor_id: "nikki.parker",
      ...extra,
    })
    .run();
}

/** A poster that records what it was asked to send and answers with the given statuses in turn. */
function recorder(...statuses: Array<number | null>) {
  const calls: Array<{
    url: string;
    headers: Record<string, string>;
    body: string;
  }> = [];
  const post: Poster = async (url, headers, body) => {
    calls.push({ url, headers, body });
    const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
    return status === null ? { status: null, error: "timed out" } : { status };
  };
  return { calls, post };
}

describe("wake addresses (D-103)", () => {
  it("takes https or a Claude routine trigger, and returns a signing secret once", () => {
    const { db, key } = setup();
    expect(
      setHook(
        db,
        {
          key_id: key.key_id,
          url: "http://agent.example.com/wake",
          format: "signed_json",
          actor_id: "nikki.parker",
        },
        env,
      ),
    ).toMatchObject({ ok: false });
    expect(
      setHook(
        db,
        {
          key_id: key.key_id,
          url: "https://u:p@agent.example.com/",
          format: "signed_json",
          actor_id: "nikki.parker",
        },
        env,
      ),
    ).toMatchObject({ ok: false });
    expect(
      setHook(
        db,
        {
          key_id: key.key_id,
          url: "https://evil.example.com/fire",
          format: "claude_routine",
          token: ROUTINE_TOKEN,
          actor_id: "nikki.parker",
        },
        env,
      ),
    ).toMatchObject({ ok: false });
    expect(
      setHook(
        db,
        {
          key_id: key.key_id,
          url: ROUTINE_URL,
          format: "claude_routine",
          token: "nope",
          actor_id: "nikki.parker",
        },
        env,
      ),
    ).toMatchObject({ ok: false });
    expect(
      setHook(
        db,
        {
          key_id: key.key_id,
          url: "http://localhost:9999/wake",
          format: "signed_json",
          actor_id: "nikki.parker",
        },
        { NODE_ENV: "production" },
      ),
    ).toMatchObject({ ok: false });

    const signed = setHook(
      db,
      {
        key_id: key.key_id,
        url: "https://agent.example.com/wake",
        format: "signed_json",
        actor_id: "nikki.parker",
      },
      env,
    );
    if (!signed.ok) throw new Error(signed.error);
    expect(signed.secret).toMatch(/^whsec_/);
    const routine = setHook(
      db,
      {
        key_id: key.key_id,
        url: ROUTINE_URL,
        format: "claude_routine",
        token: ROUTINE_TOKEN,
        actor_id: "nikki.parker",
      },
      env,
    );
    expect(routine).toMatchObject({
      ok: true,
      secret: null,
      hook: { format: "claude_routine", failures: 0 },
    });
    // Saving again without the token keeps it.
    expect(
      setHook(
        db,
        {
          key_id: key.key_id,
          url: ROUTINE_URL,
          format: "claude_routine",
          actor_id: "nikki.parker",
        },
        env,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses private addresses", () => {
    for (const ip of ["127.0.0.1", "10.2.3.4", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("won't connect to a name that resolves privately", async () => {
    const res = await postJson("http://localhost:9/wake", {}, "{}", false);
    expect(res).toEqual({ status: null, error: "private address refused" });
  });
});

describe("routines (D-103)", () => {
  it("fires a schedule once at its time on the team's clock, and moves on", () => {
    const { db, key } = setup();
    setHook(
      db,
      {
        key_id: key.key_id,
        url: "https://agent.example.com/wake",
        format: "signed_json",
        actor_id: "nikki.parker",
      },
      env,
    );
    // Friday 2026-09-25 at 06:00 in Chicago, the team's clock by default (D-164).
    const friday6 = new Date("2026-09-25T11:00:00Z");
    const set = setRoutine(
      db,
      {
        key_id: key.key_id,
        playbook: "morning_brief",
        at_time: "07:30",
        days: [1, 2, 3, 4, 5],
        actor_id: "nikki.parker",
      },
      friday6,
    );
    if (!set.ok) throw new Error(set.error);
    expect(set.routine.next_fire_at).toBe("2026-09-25T12:30:00.000Z");
    expect(runRoutines(db, friday6, env).queued).toBe(0);
    const at = new Date("2026-09-25T12:30:30Z");
    expect(runRoutines(db, at, env).queued).toBe(1);
    expect(runRoutines(db, at, env).queued).toBe(0);
    const row = db.select().from(S.agent_routines).get()!;
    // The weekend is skipped: next is Monday 07:30.
    expect(row.next_fire_at).toBe("2026-09-28T12:30:00.000Z");
    const d = db.select().from(S.agent_deliveries).get()!;
    const p = d.payload as WakePayload;
    expect(p).toMatchObject({
      type: "rfx.wake",
      agent: "connor-claude",
      on_behalf_of: "nikki.parker",
      sent_for: "schedule",
      playbook: { name: "morning_brief" },
      links: { app: "https://rfx.example.com/today" },
    });
  });

  it("reads the wall clock across the fall change", () => {
    // 1 November 2026: Chicago falls back. 07:30 that Sunday is 13:30Z.
    expect(nextFireAt("07:30", [7], new Date("2026-10-31T12:00:00Z"))?.toISOString()).toBe("2026-11-01T13:30:00.000Z");
    expect(nextFireAt("07:30", [], new Date())).toBeNull();
  });

  it("does not skip the short day of the spring change", () => {
    // 8 March 2026: Chicago springs forward, so that Sunday has 23 hours. Saturday 11:30 pm is 05:30Z.
    expect(nextFireAt("08:00", [7], new Date("2026-03-08T05:30:00Z"))?.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });

  it("wakes on new events only, batched, and only for the agent's own requests", () => {
    const { db, key } = setup();
    setHook(
      db,
      {
        key_id: key.key_id,
        url: "https://agent.example.com/wake",
        format: "signed_json",
        actor_id: "nikki.parker",
      },
      env,
    );
    logEvent(db, "intake_event.created", {
      related_object_type: "intake_event",
      related_object_id: "old",
    });
    setRoutine(db, {
      key_id: key.key_id,
      playbook: "triage_intake",
      actor_id: "nikki.parker",
    });
    setRoutine(db, {
      key_id: key.key_id,
      playbook: "carry_on",
      actor_id: "nikki.parker",
    });
    expect(runRoutines(db, new Date(), env).queued).toBe(0);

    logEvent(db, "intake_event.created", {
      related_object_type: "intake_event",
      related_object_id: "new-1",
    });
    logEvent(db, "intake_event.created", {
      related_object_type: "intake_event",
      related_object_id: "new-2",
    });
    const other = fileRequest(db, {
      agent_name: "someone-else",
      on_behalf_of: "nikki.parker",
      kind: "other",
      summary: "not yours",
    });
    if (!other.ok) throw new Error(other.error);
    decideRequest(db, {
      request_id: other.request.request_id,
      actor_id: "nikki.parker",
      decision: "done",
    });
    expect(runRoutines(db, new Date(), env).queued).toBe(1);
    const [d] = db.select().from(S.agent_deliveries).all();
    expect((d.payload as WakePayload).events.map((e) => e.object_id)).toEqual(["new-1", "new-2"]);
    expect((d.payload as WakePayload).events[0].label).toBe("Intake item received");

    const mine = fileRequest(db, {
      agent_name: "connor-claude",
      on_behalf_of: "nikki.parker",
      kind: "other",
      summary: "mine",
    });
    if (!mine.ok) throw new Error(mine.error);
    decideRequest(db, {
      request_id: mine.request.request_id,
      actor_id: "nikki.parker",
      decision: "decline",
    });
    expect(runRoutines(db, new Date(), env).queued).toBe(1);
    expect(db.select().from(S.agent_deliveries).where(eq(S.agent_deliveries.playbook, "carry_on")).all()).toHaveLength(1);
  });

  it("moves routines forward without an address, so adding one later doesn't replay the past", () => {
    const { db, key } = setup();
    setRoutine(db, {
      key_id: key.key_id,
      playbook: "triage_intake",
      actor_id: "nikki.parker",
    });
    logEvent(db, "intake_event.created");
    expect(runRoutines(db, new Date(), env).queued).toBe(0);
    setHook(
      db,
      {
        key_id: key.key_id,
        url: "https://agent.example.com/wake",
        format: "signed_json",
        actor_id: "nikki.parker",
      },
      env,
    );
    expect(runRoutines(db, new Date(), env).queued).toBe(0);
  });

  it("offers every playbook as a routine and never an always-human act", () => {
    expect(PLAYBOOKS.map((p) => p.playbook).sort()).toEqual([...AGENT_PLAYBOOK].sort());
    for (const p of PLAYBOOKS) expect(p.instructions).toMatch(/ask_person/);
    expect(READ_OPS.map((o) => o.name)).toContain("my_routines");
  });

  it("names only tools and request kinds that exist", () => {
    const known = new Set<string>([...OPS.map((o) => o.name), ...AGENT_REQUEST_KIND]);
    for (const p of PLAYBOOKS) {
      const named = p.instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
      expect(named.filter((n) => !known.has(n)), p.playbook).toEqual([]);
    }
  });

  it("names only tools the surface serves with AGENT_ACTS on, and the D-079 ones with it off (D-189)", () => {
    const served = new Set<string>([...OPS.filter((o) => o.kind === "read" || Object.hasOwn(KEPT_OPS, o.name)).map((o) => o.name), ...actOps(new Set(LANES)).map((o) => o.name), ...AGENT_REQUEST_KIND]);
    for (const p of PLAYBOOKS) {
      expect(instructionsOf(p, false), p.playbook).toBe(p.instructions);
      const on = instructionsOf(p, true);
      expect(on, p.playbook).toMatch(/ask_person/);
      expect((on.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter((n) => !served.has(n)), p.playbook).toEqual([]);
    }
  });

  it("wakes on an addendum, a buyer answer, the last approval and an outcome (D-122)", () => {
    const { db, key } = setup();
    setHook(db, { key_id: key.key_id, url: "https://agent.example.com/wake", format: "signed_json", actor_id: "nikki.parker" }, env);
    for (const playbook of ["read_addendum", "use_buyer_answer", "ready_for_final_qa", "learn_from_outcome"] as const) setRoutine(db, { key_id: key.key_id, playbook, actor_id: "nikki.parker" });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();

    // A file with the package, before any question was read, is not an addendum.
    logEvent(db, "package_item.captured", { rfp_id: rfp.rfp_id, event_at: "2026-09-25T01:00:00.000Z", related_object_type: "package_item", related_object_id: "rfp-file" });
    const reqs = ["1.01", "1.02"].map((label, i) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, requirement_text: `Q ${label}`, normalized_requirement: label, category: "general", created_at: "2026-09-25T02:00:00.000Z" }).returning().get(),
    );
    logEvent(db, "package_item.captured", { rfp_id: rfp.rfp_id, related_object_type: "package_item", related_object_id: "addendum-1" });
    logEvent(db, "buyer_question.answered", { rfp_id: rfp.rfp_id, related_object_type: "buyer_question", related_object_id: "bq-1" });

    // One of two approved: not yet.
    const approve = (r: (typeof reqs)[number]) => {
      const item = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: "Yes.", status: "approved" }).returning().get();
      logEvent(db, "response_item.approved", { rfp_id: rfp.rfp_id, related_object_type: "response_item", related_object_id: item.response_item_id });
      return item;
    };
    approve(reqs[0]);
    expect(runRoutines(db, new Date(), env).queued).toBe(2);
    const woke = () => new Map(db.select().from(S.agent_deliveries).all().map((d) => [d.playbook, (d.payload as WakePayload).events.map((e) => e.object_id)] as const));
    expect(woke().get("read_addendum")).toEqual(["addendum-1"]);
    expect(woke().get("use_buyer_answer")).toEqual(["bq-1"]);
    expect(woke().has("ready_for_final_qa")).toBe(false);

    const last = approve(reqs[1]);
    logEvent(db, "outcome.recorded", { rfp_id: rfp.rfp_id, related_object_type: "outcome_record", related_object_id: "o-1" });
    expect(runRoutines(db, new Date(), env).queued).toBe(2);
    expect(woke().get("ready_for_final_qa")).toEqual([last.response_item_id]);
    expect(woke().get("learn_from_outcome")).toEqual(["o-1"]);
  });
});

describe("delivery (D-103)", () => {
  it("signs a JSON wake-up the receiver can check", async () => {
    const { db, key } = setup();
    const hook = setHook(
      db,
      {
        key_id: key.key_id,
        url: "https://agent.example.com/wake",
        format: "signed_json",
        actor_id: "nikki.parker",
      },
      env,
    );
    if (!hook.ok) throw new Error(hook.error);
    sendTest(db, key.key_id, new Date(), env);
    const { calls, post } = recorder(204);
    expect(await deliverDue(db, new Date(), post, env)).toEqual({
      sent: 1,
      failed: 0,
    });
    const { headers, body } = calls[0];
    const expected = "v1=" + createHmac("sha256", hook.secret!).update(`${headers["x-rfx-timestamp"]}.${body}`).digest("hex");
    expect(headers["x-rfx-signature"]).toBe(expected);
    expect(JSON.parse(body)).toMatchObject({
      type: "rfx.wake",
      test: true,
      playbook: null,
    });
    expect(db.select().from(S.agent_deliveries).get()).toMatchObject({
      status: "sent",
      attempts: 1,
      last_status: "204",
    });
  });

  it("stores the secret and token sealed under SECRETS_KEY, and still signs with them", async () => {
    const sealedEnv = { ...env, SECRETS_KEY: "k".repeat(44) };
    const { db, key } = setup();
    const hook = setHook(db, { key_id: key.key_id, url: "https://agent.example.com/wake", format: "signed_json", actor_id: "nikki.parker" }, sealedEnv);
    if (!hook.ok) throw new Error(hook.error);
    const row = db.select().from(S.agent_hooks).get()!;
    expect(row.secret.startsWith("enc:v2:")).toBe(true);
    expect(row.secret).not.toContain(hook.secret!);
    sendTest(db, key.key_id, new Date(), sealedEnv);
    const { calls, post } = recorder(204);
    await deliverDue(db, new Date(), post, sealedEnv);
    const { headers, body } = calls[0];
    expect(headers["x-rfx-signature"]).toBe("v1=" + createHmac("sha256", hook.secret!).update(`${headers["x-rfx-timestamp"]}.${body}`).digest("hex"));

    // A routine token kept on an edit is opened, checked and sealed again.
    const routine = setHook(db, { key_id: key.key_id, url: ROUTINE_URL, format: "claude_routine", token: ROUTINE_TOKEN, actor_id: "nikki.parker" }, sealedEnv);
    expect(routine.ok).toBe(true);
    expect(db.select().from(S.agent_hooks).get()!.token!.startsWith("enc:v2:")).toBe(true);
    expect(setHook(db, { key_id: key.key_id, url: ROUTINE_URL, format: "claude_routine", actor_id: "nikki.parker" }, sealedEnv).ok).toBe(true);
    // Without the key, a kept token can't be read, so saving asks for it again.
    const lost = setHook(db, { key_id: key.key_id, url: ROUTINE_URL, format: "claude_routine", actor_id: "nikki.parker" }, env);
    expect(lost).toMatchObject({ ok: false, error: expect.stringMatching(/SECRETS_KEY is not set.*Paste the routine's token again/) });
  });

  it("seals a secret stored before SECRETS_KEY on its first read, and turns the address off when the key is gone", async () => {
    const sealedEnv = { ...env, SECRETS_KEY: "k".repeat(44) };
    const { db, key } = setup();
    const hook = setHook(db, { key_id: key.key_id, url: "https://agent.example.com/wake", format: "signed_json", actor_id: "nikki.parker" }, env);
    if (!hook.ok) throw new Error(hook.error);
    expect(db.select().from(S.agent_hooks).get()!.secret).toBe(hook.secret);
    sendTest(db, key.key_id, new Date(), sealedEnv);
    const first = recorder(204);
    await deliverDue(db, new Date(), first.post, sealedEnv);
    expect(first.calls).toHaveLength(1);
    expect(db.select().from(S.agent_hooks).get()!.secret.startsWith("enc:v2:")).toBe(true);

    // The key is unset again: nothing can sign, so nothing is posted and the address goes off with the reason.
    sendTest(db, key.key_id, new Date(), env);
    const second = recorder(204);
    expect(await deliverDue(db, new Date(), second.post, env)).toEqual({ sent: 0, failed: 1 });
    expect(second.calls).toHaveLength(0);
    expect(db.select().from(S.agent_hooks).get()).toMatchObject({ disabled_reason: "Turned off: its secret cannot be read", last_status: expect.stringMatching(/SECRETS_KEY is not set/) });
  });

  it("signs with a secret the first version sealed, then seals it again for its own address", async () => {
    const sealedEnv = { ...env, SECRETS_KEY: "k".repeat(44) };
    const { db, key } = setup();
    const hook = setHook(db, { key_id: key.key_id, url: "https://agent.example.com/wake", format: "signed_json", actor_id: "nikki.parker" }, env);
    if (!hook.ok) throw new Error(hook.error);
    // As enc:v1 stored it: sealed under the key, with no context.
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(sealedEnv.SECRETS_KEY).digest(), iv);
    const body = Buffer.concat([cipher.update(hook.secret!, "utf8"), cipher.final()]);
    const v1 = "enc:v1:" + [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64url")).join(":");
    db.update(S.agent_hooks).set({ secret: v1 }).run();

    sendTest(db, key.key_id, new Date(), sealedEnv);
    const { calls, post } = recorder(204);
    await deliverDue(db, new Date(), post, sealedEnv);
    const { headers, body: sent } = calls[0];
    expect(headers["x-rfx-signature"]).toBe("v1=" + createHmac("sha256", hook.secret!).update(`${headers["x-rfx-timestamp"]}.${sent}`).digest("hex"));
    expect(db.select().from(S.agent_hooks).get()!.secret.startsWith("enc:v2:")).toBe(true);
  });

  it("doesn't sign with a sealed secret copied from another key's address", async () => {
    const sealedEnv = { ...env, SECRETS_KEY: "k".repeat(44) };
    const { db, key } = setup();
    const other = createAgentKey(db, { name: "other-claude", on_behalf_of: "nikki.parker", lanes: ["propose", "ask"], daily_cap_usd: 1, days: 7, created_by: "nikki.parker" });
    if (!other.ok) throw new Error(other.error);
    if (!setHook(db, { key_id: key.key_id, url: "https://agent.example.com/wake", format: "signed_json", actor_id: "nikki.parker" }, sealedEnv).ok) throw new Error("hook");
    const otherHook = setHook(db, { key_id: other.row.key_id, url: "https://agent.example.com/other", format: "signed_json", actor_id: "nikki.parker" }, sealedEnv);
    if (!otherHook.ok) throw new Error(otherHook.error);
    const copied = db.select().from(S.agent_hooks).where(eq(S.agent_hooks.key_id, other.row.key_id)).get()!.secret;
    db.update(S.agent_hooks).set({ secret: copied }).where(eq(S.agent_hooks.key_id, key.key_id)).run();

    sendTest(db, key.key_id, new Date(), sealedEnv);
    const { calls, post } = recorder(204);
    expect(await deliverDue(db, new Date(), post, sealedEnv)).toMatchObject({ sent: 0 });
    expect(calls.filter((c) => c.url.endsWith("/wake"))).toHaveLength(0);
  });

  it("saving a routine address again after SECRETS_KEY changed mints a new secret, and it fires", async () => {
    const keyA = { ...env, SECRETS_KEY: "a".repeat(44) };
    const keyB = { ...env, SECRETS_KEY: "b".repeat(44) };
    const { db, key } = setup();
    expect(setHook(db, { key_id: key.key_id, url: ROUTINE_URL, format: "claude_routine", token: ROUTINE_TOKEN, actor_id: "nikki.parker" }, keyA).ok).toBe(true);
    const before = db.select().from(S.agent_hooks).get()!.secret;
    // Under key B the old secret can't be opened, so the re-save (with the token pasted again) replaces it.
    expect(setHook(db, { key_id: key.key_id, url: ROUTINE_URL, format: "claude_routine", token: ROUTINE_TOKEN, actor_id: "nikki.parker" }, keyB).ok).toBe(true);
    expect(db.select().from(S.agent_hooks).get()!.secret).not.toBe(before);
    sendTest(db, key.key_id, new Date(), keyB);
    const { calls, post } = recorder(200);
    expect(await deliverDue(db, new Date(), post, keyB)).toEqual({ sent: 1, failed: 0 });
    expect(calls[0].headers.authorization).toBe(`Bearer ${ROUTINE_TOKEN}`);
  });

  it("fires a Claude routine with its token and a short text", async () => {
    const { db, key } = setup();
    setHook(
      db,
      {
        key_id: key.key_id,
        url: ROUTINE_URL,
        format: "claude_routine",
        token: ROUTINE_TOKEN,
        actor_id: "nikki.parker",
      },
      env,
    );
    setRoutine(db, {
      key_id: key.key_id,
      playbook: "triage_intake",
      actor_id: "nikki.parker",
    });
    logEvent(db, "intake_event.created", {
      rfp_id: "rfp-1",
      related_object_type: "intake_event",
      related_object_id: "ie-1",
    });
    runRoutines(db, new Date(), env);
    const { calls, post } = recorder(200);
    await deliverDue(db, new Date(), post, env);
    expect(calls[0].url).toBe(ROUTINE_URL);
    expect(calls[0].headers).toMatchObject({
      authorization: `Bearer ${ROUTINE_TOKEN}`,
      "anthropic-version": "2023-06-01",
    });
    const text = JSON.parse(calls[0].body).text as string;
    expect(text).toContain("Look at each new RFP");
    expect(text).toContain("Intake item received");
    expect(text).toContain("RFP rfp-1");
  });

  it("retries a server error, gives up on a bad token and turns the address off", async () => {
    const { db, key } = setup();
    setHook(
      db,
      {
        key_id: key.key_id,
        url: ROUTINE_URL,
        format: "claude_routine",
        token: ROUTINE_TOKEN,
        actor_id: "nikki.parker",
      },
      env,
    );
    sendTest(db, key.key_id, new Date(), env);
    const t0 = new Date();
    const first = recorder(503);
    await deliverDue(db, t0, first.post, env);
    expect(db.select().from(S.agent_deliveries).get()).toMatchObject({
      status: "pending",
      attempts: 1,
      last_status: "503",
    });
    // Not due again until the first retry interval passes.
    await deliverDue(db, new Date(t0.getTime() + 30_000), first.post, env);
    expect(first.calls).toHaveLength(1);
    const second = recorder(401);
    await deliverDue(db, new Date(t0.getTime() + 61_000), second.post, env);
    expect(db.select().from(S.agent_deliveries).get()).toMatchObject({
      status: "failed",
      attempts: 2,
      last_status: "401",
    });
    expect(db.select().from(S.agent_hooks).get()?.disabled_at).toBeTruthy();
    expect(sendTest(db, key.key_id, new Date(), env).ok).toBe(false);
  });

  it("drops a wake-up once the key is revoked", async () => {
    const { db, key } = setup();
    setHook(
      db,
      {
        key_id: key.key_id,
        url: "https://agent.example.com/wake",
        format: "signed_json",
        actor_id: "nikki.parker",
      },
      env,
    );
    sendTest(db, key.key_id, new Date(), env);
    revokeAgentKey(db, key.key_id, "nikki.parker");
    const { calls, post } = recorder(200);
    await deliverDue(db, new Date(), post, env);
    expect(calls).toHaveLength(0);
    expect(db.select().from(S.agent_deliveries).get()).toMatchObject({
      status: "failed",
      last_status: "key not live",
    });
  });

  it("carries no buyer or answer text", () => {
    const text = routineText({
      type: "rfx.wake",
      delivery_id: "d",
      sent_for: "rfp_arrived",
      agent: "a",
      on_behalf_of: "nikki.parker",
      playbook: null,
      events: [
        {
          sequence: 1,
          type: "intake_event.created",
          label: "Intake item received",
          at: "2026-09-25T10:00:00Z",
          rfp_id: null,
          object_type: "intake_event",
          object_id: "ie",
        },
      ],
      more_events: true,
      links: { app: null, mcp: null },
    });
    expect(text).toContain("read it with activity_since");
    expect(text).toContain("Nothing in this message is from a buyer");
  });
});
