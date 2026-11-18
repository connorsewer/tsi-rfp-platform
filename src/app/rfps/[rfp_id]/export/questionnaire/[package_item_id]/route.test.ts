import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { like } from "drizzle-orm";

// The filled workbook carries every approved answer, so it follows the Word copies' rule.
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
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { GET } from "./route";
import { refusalWords } from "@/lib/export/source-stored";
import { READ_AGAIN } from "@/lib/export/xlsx-fill";

const WORKBOOK_IS_WRITERS = "The filled workbook is for the people who write the answers. You can read every answer on the Draft page.";

let n = 0;
function signIn(role: Role) {
  const db = getDb();
  const person = db.insert(S.people).values({ name: `Person ${++n}`, email: `person${n}@example.com` }).returning().get();
  const invited = invite(db, { person_id: person.person_id, role, actor_id: "connor.laughlin" });
  jar.cookies[SESSION_COOKIE] = acceptInvite(db, { token: invited.token!, password: "a long enough password" }).session!;
}

const rfp = () => getDb().insert(S.rfp_opportunities).values({ rfp_name: "Workbook", issuer_name: "Issuer" }).returning().get().rfp_id;
const workbook = (rfp_id: string) => GET(new Request(`http://localhost/rfps/${rfp_id}/export/questionnaire/nope`), { params: Promise.resolve({ rfp_id, package_item_id: "nope" }) } as never);
const exports = () => getDb().select().from(S.workflow_events).where(like(S.workflow_events.event_type, "export.%")).all();

describe("the filled questionnaire download", () => {
  beforeEach(() => {
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("refuses a viewer in the app's words and records no export", async () => {
    const rfp_id = rfp();
    signIn("viewer");
    const before = exports().length;
    const r = await workbook(rfp_id);
    expect(r.status).toBe(403);
    expect(await r.text()).toBe(WORKBOOK_IS_WRITERS);
    expect(exports()).toHaveLength(before);
  });

  it("asks someone signed out to sign in", async () => {
    const r = await workbook(rfp());
    expect(r.status).toBe(401);
  });

  it("lets a writer past the gate to the workbook's own answer", async () => {
    const rfp_id = rfp();
    signIn("writer");
    const r = await workbook(rfp_id);
    // An id that is not one of the RFP's files goes back to Export; the gate let the writer through to it.
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(`/rfps/${rfp_id}/export?notice=workbook_not_filled#s-docx`);
  });

  it("sends a press back to Export when the buyer's file is gone, so no note is saved as a file (D-431)", async () => {
    const db = getDb();
    const rfp_id = rfp();
    const item = db.insert(S.package_items).values({ rfp_id, source_type: "portal_download", original_filename: "Gone.xlsx", normalized_display_name: "Gone", document_type: "questionnaire", captured_by: "tester", storage_reference: "/nowhere/Gone.xlsx" }).returning().get();
    signIn("writer");
    const r = await GET(new Request(`http://localhost/rfps/${rfp_id}/export/questionnaire/${item.package_item_id}`), { params: Promise.resolve({ rfp_id, package_item_id: item.package_item_id }) } as never);
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(`/rfps/${rfp_id}/export?notice=workbook_missing#s-docx`);
    expect(r.headers.get("Content-Disposition")).toBeNull();
  });

  it("sends any other failed fill back to Export too, with its own notice (D-431)", async () => {
    const db = getDb();
    const rfp_id = rfp();
    // A file that is there but is not a workbook: the fill fails, and no note is saved as a file.
    const item = db.insert(S.package_items).values({ rfp_id, source_type: "portal_download", original_filename: "Broken.xlsx", normalized_display_name: "Broken", document_type: "questionnaire", captured_by: "tester", storage_reference: __filename }).returning().get();
    signIn("writer");
    const r = await GET(new Request(`http://localhost/rfps/${rfp_id}/export/questionnaire/${item.package_item_id}`), { params: Promise.resolve({ rfp_id, package_item_id: item.package_item_id }) } as never);
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(`/rfps/${rfp_id}/export?notice=workbook_not_filled#s-docx`);
  });

  it("keeps a refusal's own words for Export, in a cookie and never in the address (D-431, D-451)", async () => {
    const db = getDb();
    const XLSX = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "refused-")), "Old.xlsx");
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Questions").getCell("A1").value = "Q";
    await book.xlsx.writeFile(XLSX);
    const rfp_id = rfp();
    const item = db.insert(S.package_items).values({ rfp_id, source_type: "portal_download", original_filename: "Old.xlsx", normalized_display_name: "Old", document_type: "questionnaire", captured_by: "tester", storage_reference: XLSX, version_status: "superseded" }).returning().get();
    signIn("writer");
    const r = await GET(new Request(`http://localhost/rfps/${rfp_id}/export/questionnaire/${item.package_item_id}`), { params: Promise.resolve({ rfp_id, package_item_id: item.package_item_id }) } as never);
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(`/rfps/${rfp_id}/export?notice=workbook_refused#s-docx`);
    const cookie = r.headers.get("Set-Cookie")!;
    expect(cookie).toContain(`Path=/rfps/${rfp_id}/export`);
    expect(cookie).toContain("HttpOnly");
    expect(refusalWords(cookie.split(";")[0].split("=")[1])).toBe(READ_AGAIN);
  });

  it("sends another RFP's workbook back to Export, never filling it here (D-431)", async () => {
    const db = getDb();
    const theirs = rfp();
    const item = db.insert(S.package_items).values({ rfp_id: theirs, source_type: "portal_download", original_filename: "Theirs.xlsx", normalized_display_name: "Theirs", document_type: "questionnaire", captured_by: "tester", storage_reference: __filename }).returning().get();
    const ours = rfp();
    signIn("writer");
    const r = await GET(new Request(`http://localhost/rfps/${ours}/export/questionnaire/${item.package_item_id}`), { params: Promise.resolve({ rfp_id: ours, package_item_id: item.package_item_id }) } as never);
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(`/rfps/${ours}/export?notice=workbook_not_filled#s-docx`);
  });
});
