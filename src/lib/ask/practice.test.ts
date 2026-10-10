import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { startPractice } from "@/lib/tour/practice";
import { NOT_FOUND, readItems } from "./items";
import { openConversation } from "./store";
import { askTools } from "./tools";
import { readView, VIEWS } from "./views";

// D-132: someone else's practice RFP reads to Ask exactly as an RFP that was never there, at every
// door a turn reads through, as its pages 404 in the app. Its own person reads it as any other.

const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one.t" };
const W2: Principal = { person_id: "p-w2", actor_id: "will.two", role: "writer", via: "ask", correlation_id: "ask.will.two.t" };
const SA: Principal = { person_id: "p-sa", actor_id: "sam.admin", role: "super_admin", via: "ask", correlation_id: "ask.sam.admin.t" };

const db = openDb(":memory:");
const practice = startPractice(db, W1.actor_id, new Date("2026-10-09T15:00:00Z"));
const requirement = db.select().from(S.requirements).all().find((r) => r.rfp_id === practice)!;
const NOWHERE = "00000000-0000-0000-0000-000000000000";

const run = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(input, { toolCallId: "c", messages: [], context: {} }) as Promise<Record<string, unknown>>;
const tools = (p: Principal) => askTools({ db, principal: p, turn_id: `t-${p.actor_id}` });
/** What a door says for `id`, with the id itself taken out, so another's practice RFP and an id no RFP has compare equal. */
const as = (id: string, said: unknown) => JSON.parse(JSON.stringify(said).replaceAll(id, "<rfp>"));

describe("another person's practice RFP, to Ask (D-132)", () => {
  it("is a page that isn't there through page_read, and its own person reads it", async () => {
    expect(requirement).toBeDefined();
    for (const page of ["", "/requirements", "/plan", "/package"]) {
      for (const who of [W2, SA]) {
        const hidden = await run(tools(who).page_read, { path: `/rfps/${practice}${page}` });
        expect(hidden, `${who.actor_id} ${page}`).toMatchObject({ ok: false });
        expect(as(practice, hidden)).toEqual(as(NOWHERE, await run(tools(who).page_read, { path: `/rfps/${NOWHERE}${page}` })));
      }
      expect(await run(tools(W1).page_read, { path: `/rfps/${practice}${page}` }), page).toMatchObject({ ok: true });
    }
    expect(await readView(db, W2, `/rfps/${practice}/requirements`, VIEWS)).toMatchObject({ ok: false, message: sentence(REFUSALS.page_missing({ path: `/rfps/${practice}/requirements` })) });
  });

  it("is a button to a page like any id's through page_open, which reads nothing", async () => {
    const hidden = await run(tools(W2).page_open, { path: `/rfps/${practice}/plan` });
    expect(as(practice, hidden)).toEqual(as(NOWHERE, await run(tools(W2).page_open, { path: `/rfps/${NOWHERE}/plan` })));
  });

  it("is a record that reads as none when pinned to a message", async () => {
    const read = (p: Principal) => (path: string) => readView(db, p, path, VIEWS);
    const hidden = await readItems(read(W2), [
      { kind: "rfp", id: practice },
      { kind: "question", id: requirement.requirement_id, rfp_id: practice },
    ]);
    expect(hidden.map((i) => "says" in i && i.says)).toEqual([NOT_FOUND, NOT_FOUND]);
    const own = await readItems(read(W1), [{ kind: "question", id: requirement.requirement_id, rfp_id: practice }]);
    expect(own[0]).toMatchObject({ label: expect.any(String) });
  });

  it("finds what an id no RFP has finds through app_search, and starts no conversation", async () => {
    const query = requirement.requirement_text.split(/\s+/).slice(0, 3).join(" ");
    const hidden = await run(tools(W2).app_search, { query, rfp_id: practice });
    expect(as(practice, hidden)).toEqual(as(NOWHERE, await run(tools(W2).app_search, { query, rfp_id: NOWHERE })));
    expect(JSON.stringify(hidden)).not.toContain(requirement.requirement_id);
    expect(JSON.stringify(await run(tools(W1).app_search, { query, rfp_id: practice }))).toContain(requirement.requirement_id);

    expect(openConversation(db, W2, { scope: "rfp", rfp_id: practice })).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_rfp_missing()) });
    expect(openConversation(db, W1, { scope: "rfp", rfp_id: practice })).toMatchObject({ ok: true });
  });
});
