import { beforeEach, describe, expect, it, vi } from "vitest";
import { like } from "drizzle-orm";

// A Word copy is the Draft page's to give, so only a writer or a super admin takes one.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies[name] ? { value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { acceptInvite, invite, type Role } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { WORD_IS_WRITERS } from "@/lib/export/takes-word";
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { GET as proposalFile } from "../../drafting/proposal/file/route";
import { GET as wordCopy } from "./route";

let n = 0;
function signIn(role: Role) {
  const db = getDb();
  const person = db.insert(S.people).values({ name: `Person ${++n}`, email: `person${n}@example.com` }).returning().get();
  const invited = invite(db, { person_id: person.person_id, role, actor_id: "connor.laughlin" });
  jar.cookies[SESSION_COOKIE] = acceptInvite(db, { token: invited.token!, password: "a long enough password" }).session!;
}

function rfp(lifecycle_state: "package_ready" | "drafting" = "drafting") {
  const db = getDb();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Word", issuer_name: "Issuer", lifecycle_state }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, kind: "question", requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC.", status: "approved" }).run();
  return rfp_id;
}

const params = (rfp_id: string) => ({ params: Promise.resolve({ rfp_id }) });
const word = (rfp_id: string, query = "") => wordCopy(new Request(`http://localhost/rfps/${rfp_id}/export/word${query}`), params(rfp_id) as never);
const proposal = (rfp_id: string) => proposalFile(new Request(`http://localhost/rfps/${rfp_id}/drafting/proposal/file`), params(rfp_id) as never);
const exports = () => getDb().select().from(S.workflow_events).where(like(S.workflow_events.event_type, "export.%")).all();

describe("the Word routes", () => {
  beforeEach(() => {
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("refuse a viewer every copy, in the app's words, and record no export", async () => {
    const rfp_id = rfp();
    signIn("viewer");
    const before = exports().length;
    // W3's take-out (`?out=1`) too, with the Word desk on: a viewer marks nothing out.
    vi.stubEnv("WORD_DESK", "on");
    for (const r of [await word(rfp_id), await word(rfp_id, "?copy=approved"), await word(rfp_id, "?notes=1&out=1"), await proposal(rfp_id)]) {
      expect(r.status).toBe(403);
      expect(await r.text()).toBe(WORD_IS_WRITERS);
    }
    expect(exports()).toHaveLength(before);
  });

  it("ask someone signed out to sign in", async () => {
    const rfp_id = rfp();
    const r = await word(rfp_id);
    expect(r.status).toBe(401);
    expect(await r.text()).toBe("Sign in again to make this change.");
    expect((await proposal(rfp_id)).status).toBe(401);
  });

  it("give a writer the working copy, recorded as theirs, and take them on to the proposal's own rules", async () => {
    const rfp_id = rfp();
    signIn("writer");
    const r = await word(rfp_id);
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toContain("wordprocessingml");
    expect(exports().at(-1)).toMatchObject({ rfp_id, event_type: "export.word_downloaded", actor_type: "user" });
    // Past the gate, the proposal route names the step that opens it.
    const early = await proposal(rfp("package_ready"));
    expect(early.status).toBe(409);
    expect(await early.text()).toBe("The proposal opens once the tier and plan are confirmed on Plan & assign.");
  });

  it("give a super admin the proposal at any stage, as a draft, recorded as theirs (D-225)", async () => {
    const rfp_id = rfp("package_ready");
    signIn("super_admin");
    const r = await proposal(rfp_id);
    expect(r.status).toBe(200);
    expect(decodeURIComponent(r.headers.get("Content-Disposition") ?? "")).toContain("proposal DRAFT.docx");
    const taken = getDb().select().from(S.workflow_events).where(like(S.workflow_events.event_type, "proposal.%")).all().filter((e) => e.rfp_id === rfp_id);
    expect(taken).toMatchObject([{ event_type: "proposal.downloaded", actor_type: "user", metadata: { draft: true } }]);
    expect(getDb().select().from(S.rfp_opportunities).all().find((x) => x.rfp_id === rfp_id)?.lifecycle_state).toBe("package_ready");
  });
});
