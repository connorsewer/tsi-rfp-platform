import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// D-218: the one door a file attached in Ask comes through. Signed in, a writer or a super admin,
// while Ask may act; one file in a form, with its length; never a path from its name.
const who = vi.hoisted(() => ({ me: null as null | { personId: string; actorId: string; name: string; email: null; role: "writer" | "viewer" | "super_admin" } }));
vi.mock("@/lib/shell/me", () => ({ currentMe: async () => who.me }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { ASK_FILE_DIR } from "@/lib/attached/files";
import { getDb } from "@/lib/domain/db";
import { ask_files } from "@/lib/domain/schema";
import { crossSiteRefusal, REQUEST_LIMITS, sizeRefusal } from "@/lib/shell/request-guard";
import { isAgentPath, isReviewPath } from "@/lib/shell/site-gate";
import { POST } from "./route";

const PATH = "/api/ask/files";
const NEIL = { personId: "p-neil", actorId: "neil.brooks", name: "Neil Brooks", email: null, role: "writer" as const };
let stored: string[] = [];

/** A form as the browser sends it: its own boundary, and its length. */
async function post(fill: (form: FormData) => void, headers: Record<string, string> = {}) {
  const form = new FormData();
  fill(form);
  const encoded = new Request("http://localhost", { method: "POST", body: form });
  const body = Buffer.from(await encoded.arrayBuffer());
  const res = await POST(new NextRequest(`http://localhost${PATH}`, { method: "POST", headers: { "content-type": encoded.headers.get("content-type")!, "content-length": String(body.length), ...headers }, body }));
  const json = await res.json();
  if (json.ok) stored.push(json.file.file_id);
  return { status: res.status, json, cache: res.headers.get("cache-control") };
}
const aFile = (name = "Addendum 2.pdf", text = "%PDF the addendum") => (form: FormData) => form.append("file", new File([text], name, { type: "application/pdf" }));

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
  who.me = NEIL;
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const id of stored) fs.rmSync(path.join(ASK_FILE_DIR, id), { recursive: true, force: true });
  stored = [];
});

describe("POST /api/ask/files", () => {
  it("stores one file for the person who sent it and says its id, name, size and type", async () => {
    const r = await post(aFile("../Addendum 2.pdf"));
    expect(r).toEqual({ status: 200, json: { ok: true, file: { file_id: expect.any(String), name: "Addendum 2.pdf", size_bytes: 17, type: "PDF" } }, cache: "no-store" });
    const row = getDb().select().from(ask_files).all().find((f) => f.file_id === r.json.file.file_id)!;
    expect(row).toMatchObject({ actor_id: "neil.brooks", name: "Addendum 2.pdf" });
    expect(row.stored_path).toBe(path.join(ASK_FILE_DIR, row.file_id, `${row.file_id}.pdf`));
    expect(fs.readFileSync(row.stored_path, "utf8")).toBe("%PDF the addendum");
  });

  it("isn't there while Ask can't act", async () => {
    vi.stubEnv("ASK_ACTS", "");
    expect((await post(aFile())).status).toBe(404);
  });

  it("takes a file only from a signed-in writer or super admin", async () => {
    who.me = null;
    expect(await post(aFile())).toMatchObject({ status: 401, json: { message: sentence(REFUSALS.signed_out()) } });
    who.me = { ...NEIL, role: "viewer" };
    expect(await post(aFile())).toMatchObject({ status: 403, json: { message: sentence(REFUSALS.role_writer()) } });
    who.me = { ...NEIL, role: "super_admin" };
    expect((await post(aFile())).status).toBe(200);
  });

  it("takes one file in a form, with its length, and nothing else", async () => {
    const before = getDb().select().from(ask_files).all().length;
    const one = "Send one file, and nothing else.";
    expect(await post((f) => (aFile("a.pdf")(f), aFile("b.pdf")(f)))).toMatchObject({ status: 400, json: { message: one } });
    expect(await post((f) => (aFile()(f), f.append("note", "round 2")))).toMatchObject({ status: 400, json: { message: one } });
    expect(await post((f) => f.append("file", "just text"))).toMatchObject({ status: 400, json: { message: one } });
    expect(await post((f) => f.append("upload", new File(["x"], "x.pdf")))).toMatchObject({ status: 400, json: { message: one } });

    const json = await POST(new NextRequest(`http://localhost${PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(json.status).toBe(415);
    const unsized = await POST(new NextRequest(`http://localhost${PATH}`, { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" }, body: "--x--" }));
    expect(unsized.status).toBe(411);
    expect((await post(aFile(), { "content-length": String(REQUEST_LIMITS.uploadBytes + 1) })).status).toBe(413);
    expect(await post(aFile("empty.pdf", ""))).toMatchObject({ status: 400, json: { message: "That file is empty." } });
    expect(getDb().select().from(ask_files).all()).toHaveLength(before);
  });

  it("sits behind the proxy's guards: another site's write, one naming no page, and a body past the upload limit are refused before it", () => {
    expect(isAgentPath(PATH) || isReviewPath(PATH)).toBe(false);
    const exempt = false;
    expect(crossSiteRefusal("POST", new Headers({ host: "tsi.example", origin: "https://elsewhere.example" }), { exempt, signedIn: true })).toMatchObject({ status: 403 });
    expect(crossSiteRefusal("POST", new Headers({ host: "tsi.example" }), { exempt, signedIn: true })).toMatchObject({ status: 403 });
    expect(crossSiteRefusal("POST", new Headers({ host: "tsi.example", origin: "https://tsi.example" }), { exempt, signedIn: true })).toBeNull();
    const multipart = (length: number) => new Headers({ "content-type": "multipart/form-data; boundary=x", "content-length": String(length) });
    expect(sizeRefusal("POST", PATH, multipart(REQUEST_LIMITS.uploadBytes + 1), { review: false })).toMatchObject({ status: 413 });
    expect(sizeRefusal("POST", PATH, multipart(REQUEST_LIMITS.uploadBytes), { review: false })).toBeNull();
  });
});
