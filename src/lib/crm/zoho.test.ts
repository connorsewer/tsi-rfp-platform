import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { applyZohoImport } from "@/lib/rfp/zoho-import";
import { crmFacts } from "@/lib/rfp/crm-tracked";
import { autoCrmSync, crmSyncStarted, lastCrmSync, previewCrmSync, resetCrmSyncState, runCrmSync } from "./sync";
import { zohoAdapter, zohoRecordToRow, zohoText } from "./zoho";

const ENV = { CRM_CLIENT_ID: "id", CRM_CLIENT_SECRET: "secret", CRM_REFRESH_TOKEN: "refresh" };

const FIELDS = [
  { api_name: "Tag", field_label: "Tag", data_type: "text" },
  { api_name: "Name", field_label: "Zoho RFP Number", data_type: "autonumber" },
  { api_name: "Owner", field_label: "RFP Record Owner", data_type: "ownerlookup" },
  { api_name: "id", field_label: "Record Id", data_type: "bigint" },
  { api_name: "Client_Prospect_Name", field_label: "Client / Prospect Name", data_type: "lookup" },
  { api_name: "RFP_Name", field_label: "RFP Name", data_type: "text" },
  { api_name: "Status_Determining_In_Progress", field_label: "Status", data_type: "picklist" },
  { api_name: "Disposition_Won_Lost", field_label: "Disposition (Won / Lost)", data_type: "picklist" },
  { api_name: "Due_Date", field_label: "Due Date", data_type: "datetime" },
  { api_name: "TCV", field_label: "TCV", data_type: "currency" },
  { api_name: "Pricing_Review", field_label: "Pricing Review", data_type: "boolean" },
  { api_name: "Deal_Owner", field_label: "Deal Owner", data_type: "multiuserlookup" },
  { api_name: "Deal", field_label: "Deal", data_type: "lookup" },
  { api_name: "Pricing_Model", field_label: "Pricing Model", data_type: "text" },
  { api_name: "HR_Share_URL", field_label: "HR - Share URL", data_type: "website" },
];

/** Fictional records in the API's shape: no TSI data. */
const RECORDS = [
  {
    id: "900001",
    Name: "RFPS - 01",
    Owner: { name: "Pat Lead", id: "1", email: "pat@example.com" },
    Client_Prospect_Name: { name: "Harbor County", id: "5" },
    RFP_Name: "Harbor County Collections",
    Status_Determining_In_Progress: "Submitted",
    Disposition_Won_Lost: "Won",
    Due_Date: "2026-02-10T17:00:00-05:00",
    TCV: 1200000,
    Pricing_Review: true,
    Deal_Owner: [{ Deal_Owner: { name: "Sam Seller", id: "2" }, id: "9" }],
    Deal: { name: "Harbor County - Collections", id: "d1" },
    Pricing_Model: "Contingency fee",
    HR_Share_URL: "https://example.com/hr",
  },
  {
    id: "900002",
    Name: "RFPS - 02",
    Owner: { name: "Pat Lead", id: "1" },
    Client_Prospect_Name: { name: "Valley Transit", id: "6" },
    RFP_Name: "Valley Transit Fines",
    Status_Determining_In_Progress: "Determining Whether to Respond",
    Disposition_Won_Lost: null,
    Due_Date: "2026-10-02T15:00:00-05:00",
    TCV: 0,
    Pricing_Review: false,
    Deal_Owner: null,
  },
];

function fakeZoho(opts: { records?: typeof RECORDS; fields?: typeof FIELDS; pageSize?: number; tokenError?: string; expireOnce?: boolean; noDeals?: boolean } = {}) {
  const calls: string[] = [];
  let expired = opts.expireOnce ?? false;
  const records = opts.records ?? RECORDS;
  const size = opts.pageSize ?? 200;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/oauth/v2/token") {
      if (opts.tokenError) return json({ error: opts.tokenError });
      return json({ access_token: "tok", api_domain: "https://api.test", expires_in: 3600 });
    }
    expect((init?.headers as Record<string, string>)?.Authorization).toBe("Zoho-oauthtoken tok");
    if (expired) {
      expired = false;
      return json({ code: "INVALID_TOKEN" }, 401);
    }
    if (url.pathname === "/crm/v8/org") return json({ org: [{ company_name: "Fictional Co" }] });
    if (url.pathname === "/crm/v8/users") return json({ users: [{ full_name: "RFX Platform" }] });
    if (url.pathname === "/crm/v8/settings/fields") return json({ fields: opts.fields ?? FIELDS });
    if (url.pathname === "/crm/v8/Deals") {
      if (opts.noDeals) return json({ code: "OAUTH_SCOPE_MISMATCH" }, 401);
      expect(url.searchParams.get("ids")).toBe("d1");
      return json({ data: [{ id: "d1", Owner: { name: "Sam Seller", id: "2" }, Stage: "Closed Won", Closed_Reason_Detail: "Best price and references", Reason_for_Passing_on_Deal: null }] });
    }
    if (url.pathname === "/crm/v8/RFPS_Details") {
      const fields = url.searchParams.get("fields")!.split(",");
      expect(fields).not.toContain("Tag");
      expect(fields[0]).toBe("id");
      const start = Number(url.searchParams.get("page_token") ?? 0);
      // As the CRM does: a record list leaves out multi-user lookups such as Deal_Owner.
      const page = records.slice(start, start + size).map(({ Deal_Owner: _, ...r }) => r);
      if (!page.length) return new Response(null, { status: 204 });
      const more = start + size < records.length;
      return json({ data: page, info: { more_records: more, next_page_token: more ? String(start + size) : null } });
    }
    const one = url.pathname.match(/^\/crm\/v8\/RFPS_Details\/(\w+)$/);
    if (one) {
      // As the CRM does: a record it doesn't hold answers 204 with no body.
      const r = records.find((x) => String(x.id) === one[1]);
      return r ? json({ data: [r] }) : one[1] === "broken" ? json({ code: "INTERNAL_ERROR" }, 500) : new Response(null, { status: 204 });
    }
    return json({ code: "INVALID_URL_PATTERN" }, 404);
  }) as typeof fetch;
  return { fetch: f, calls };
}

describe("Zoho CRM adapter (D-136)", () => {
  it("says an RFP record is gone only when the CRM answers it has none (D-348)", async () => {
    const a = zohoAdapter({ env: ENV, fetch: fakeZoho().fetch });
    await expect(a.rfpRecordGone!("900002")).resolves.toBe(false);
    await expect(a.rfpRecordGone!("999999")).resolves.toBe(true);
    await expect(a.rfpRecordGone!("broken")).rejects.toThrow(/INTERNAL_ERROR/);
  });

  it("reads values as the export shows them", () => {
    expect(zohoText({ name: "Harbor County", id: "5" })).toBe("Harbor County");
    expect(zohoText([{ Deal_Owner: { name: "Sam Seller", id: "2" }, id: "9" }])).toBe("Sam Seller");
    expect(zohoText(["Portal", "Email"])).toBe("Portal, Email");
    expect(zohoText(1200000)).toBe("1200000");
    expect(zohoText(false)).toBe("No");
    expect(zohoText(null)).toBe("");
    const row = zohoRecordToRow(RECORDS[1], FIELDS, 3);
    expect(row).toEqual({
      line: 3,
      cells: {
        "Zoho RFP Number": "RFPS - 02",
        "RFP Record Owner": "Pat Lead",
        "Record Id": "900002",
        "Client / Prospect Name": "Valley Transit",
        "RFP Name": "Valley Transit Fines",
        Status: "Determining Whether to Respond",
        "Due Date": "2026-10-02T15:00:00-05:00",
        TCV: "0",
        "Pricing Review": "No",
      },
    });
  });

  it("is configured only with all three keys, and says so plainly when one is missing", async () => {
    expect(zohoAdapter({ env: ENV }).configured()).toBe(true);
    const missing = zohoAdapter({ env: { ...ENV, CRM_REFRESH_TOKEN: " " }, fetch: fakeZoho().fetch });
    expect(missing.configured()).toBe(false);
    await expect(missing.check()).rejects.toThrow(/CRM_REFRESH_TOKEN/);
  });

  it("checks the connection without reading records", async () => {
    const z = fakeZoho();
    await expect(zohoAdapter({ env: ENV, fetch: z.fetch }).check()).resolves.toEqual({ org: "Fictional Co", user: "RFX Platform" });
    expect(z.calls.some((c) => c.includes("RFPS_Details"))).toBe(false);
  });

  it("turns a refused token into a sentence that names the variable to fix", async () => {
    const z = fakeZoho({ tokenError: "invalid_code" });
    await expect(zohoAdapter({ env: ENV, fetch: z.fetch }).check()).rejects.toThrow(/CRM_REFRESH_TOKEN/);
  });

  it("reads every page, signs in once, and signs in again when Zoho says the token ended", async () => {
    const z = fakeZoho({ pageSize: 1, expireOnce: true });
    const a = zohoAdapter({ env: ENV, fetch: z.fetch });
    const { rows, headers } = await a.readRfps();
    expect(rows.map((r) => r.cells["Record Id"])).toEqual(["900001", "900002"]);
    expect(headers).toContain("RFP Name");
    expect(headers).not.toContain("Tag");
    await a.readRfps();
    expect(z.calls.filter((c) => c === "POST /oauth/v2/token")).toHaveLength(2);
    // Only GETs, apart from the token.
    expect(z.calls.filter((c) => !c.startsWith("GET ") && c !== "POST /oauth/v2/token")).toEqual([]);
  });

  it("always reads the future-RFP flag, even when the module has more than 50 fields (D-266)", async () => {
    const extra = Array.from({ length: 50 }, (_, i) => ({ api_name: `Extra_${i}`, field_label: `Extra ${i}`, data_type: "text" }));
    const flag = { api_name: "Future_Anticipated_RFP", field_label: "Future / Anticipated RFP?", data_type: "picklist" };
    const records = RECORDS.map((r, i) => ({ ...r, Future_Anticipated_RFP: i === 0 ? "Yes" : null }));
    const z = fakeZoho({ fields: [...FIELDS, ...extra, flag], records: records as typeof RECORDS });
    const { rows, headers } = await zohoAdapter({ env: ENV, fetch: z.fetch }).readRfps();
    expect(headers).toContain("Future / Anticipated RFP?");
    expect(headers).toContain("Record Id");
    expect(headers.filter((h) => h !== "Deal Stage" && !h.startsWith("Deal ")).length).toBeLessThanOrEqual(50);
    expect(rows.map((r) => r.cells["Future / Anticipated RFP?"] ?? null)).toEqual(["Yes", null]);

    // A renamed label still reaches the import under the name it reads.
    const renamed = fakeZoho({ fields: [...FIELDS, { ...flag, field_label: "Future RFP?" }], records: records as typeof RECORDS });
    const again = await zohoAdapter({ env: ENV, fetch: renamed.fetch }).readRfps();
    expect(again.headers).toContain("Future / Anticipated RFP?");
    expect(again.rows[0].cells["Future / Anticipated RFP?"]).toBe("Yes");
  });
});

describe("CRM fields and the linked deal (D-138)", () => {
  it("reads each RFP's deal stage and close reason, and shows them with the contact and pricing model", async () => {
    const db = openDb(":memory:");
    const a = zohoAdapter({ env: ENV, fetch: fakeZoho().fetch });
    const { rows, headers } = await a.readRfps();
    expect(rows[0].cells).toMatchObject({ "Deal Stage": "Closed Won", "Deal Closed Reason": "Best price and references" });
    expect(rows[1].cells["Deal Stage"]).toBeUndefined();
    expect(headers).toContain("Deal Stage");
    await runCrmSync(db, a, "connor");
    const harbor = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900001")).get()!;
    // D-301: the deal's owner, never the record's owner (Pat Lead).
    expect(db.select().from(people).where(eq(people.person_id, harbor.opportunity_owner_id ?? "")).get()?.name).toBe("Sam Seller");
    expect(crmFacts(db, harbor.rfp_id)).toEqual([
      { label: "Pricing model", value: "Contingency fee" },
      { label: "Deal", value: "Harbor County - Collections" },
      { label: "Deal owner", value: "Sam Seller" },
      { label: "Deal stage", value: "Closed Won" },
      { label: "Close reason", value: "Best price and references" },
      { label: "HR review", value: "Open", href: "https://example.com/hr" },
    ]);
  });

  it("still syncs the RFPs when the token can't read deals", async () => {
    const { rows } = await zohoAdapter({ env: ENV, fetch: fakeZoho({ noDeals: true }).fetch }).readRfps();
    expect(rows).toHaveLength(2);
    expect(rows[0].cells["Deal Stage"]).toBeUndefined();
  });
});

describe("CRM sync (D-136)", () => {
  beforeEach(() => resetCrmSyncState());

  it("previews, then a person's sync writes by the import's rules and starts the timer", async () => {
    const db = openDb(":memory:");
    const a = zohoAdapter({ env: ENV, fetch: fakeZoho().fetch });
    // Before the first sync, the timer does nothing.
    expect(await autoCrmSync(db, a)).toBeNull();
    const plan = await previewCrmSync(db, a);
    expect(plan.counts).toEqual({ new: 2, update: 0, unchanged: 0, skip: 0 });
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(0);

    expect(await runCrmSync(db, a, "connor")).toMatchObject({ created: 2 });
    expect(crmSyncStarted(db)).toBe(true);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900001")).get()).toMatchObject({ lifecycle_state: "won_closed" });
    expect(lastCrmSync()).toMatchObject({ ok: true, message: expect.stringMatching(/2 added/) });
  });

  it("the timer writes only when the CRM changed, as the integration", async () => {
    const db = openDb(":memory:");
    await runCrmSync(db, zohoAdapter({ env: ENV, fetch: fakeZoho().fetch }), "connor");
    const events = () => db.select().from(workflow_events).where(eq(workflow_events.event_type, "zoho.rfps_imported")).all();
    expect(events()).toHaveLength(1);

    const quiet = await autoCrmSync(db, zohoAdapter({ env: ENV, fetch: fakeZoho().fetch }));
    expect(quiet).toMatchObject({ ok: true, message: expect.stringMatching(/No changes/) });
    expect(events()).toHaveLength(1);

    const moved = RECORDS.map((r) => (r.id === "900002" ? { ...r, Status_Determining_In_Progress: "Submitted" } : r));
    const run = await autoCrmSync(db, zohoAdapter({ env: ENV, fetch: fakeZoho({ records: moved }).fetch }));
    expect(run).toMatchObject({ ok: true, message: expect.stringMatching(/1 updated/) });
    expect(events()).toHaveLength(2);
    expect(events()[1]).toMatchObject({ actor_type: "integration", actor_id: "crm.sync", metadata: expect.objectContaining({ source: "crm" }) });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900002")).get()).toMatchObject({ lifecycle_state: "awaiting_outcome" });
  });

  it("a record the Excel import brought in reads as unchanged, though the export had Last Activity Time", async () => {
    const db = openDb(":memory:");
    const a = zohoAdapter({ env: ENV, fetch: fakeZoho().fetch });
    const { rows, headers } = await a.readRfps();
    const exported = rows.map((r) => ({ ...r, cells: { "Last Activity Time": "2026-09-18T14:12:51-05:00", ...r.cells } }));
    applyZohoImport(db, exported, "nikki.parker", ["Last Activity Time", ...headers]);
    expect((await previewCrmSync(db, a)).counts).toEqual({ new: 0, update: 0, unchanged: 2, skip: 0 });
  });

  it("a failed read is reported, not thrown, and writes nothing", async () => {
    const db = openDb(":memory:");
    await runCrmSync(db, zohoAdapter({ env: ENV, fetch: fakeZoho().fetch }), "connor");
    const r = await autoCrmSync(db, zohoAdapter({ env: ENV, fetch: fakeZoho({ tokenError: "invalid_client" }).fetch }));
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/CRM_CLIENT_ID/) });
  });
});

describe("finding and creating records (D-180)", () => {
  function fetcher(answer: (url: URL, init?: RequestInit) => { status: number; body?: unknown }) {
    const calls: Array<{ url: URL; init?: RequestInit }> = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      if (url.pathname.endsWith("/oauth/v2/token")) return new Response(JSON.stringify({ access_token: "t", api_domain: "https://api.example", expires_in: 3600 }), { status: 200 });
      const a = answer(url, init);
      return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status });
    }) as typeof fetch;
    return { f, calls };
  }

  it("searches accounts with a clean word, reads none as an empty list, and creates with a POST", async () => {
    const { f, calls } = fetcher((url, init) => {
      if (url.pathname.endsWith("/Accounts/search")) return url.searchParams.get("word") === "City of Harbor" ? { status: 200, body: { data: [{ id: "500", Account_Name: "City of Harbor", Billing_State: "WA" }] } } : { status: 204 };
      if (init?.method === "POST") return { status: 201, body: { data: [{ code: "SUCCESS", details: { id: "777" } }] } };
      return { status: 404, body: { code: "INVALID_URL_PATTERN" } };
    });
    const a = zohoAdapter({ env: ENV, fetch: f });
    expect(await a.findAccounts!("City of (Harbor)")).toEqual([{ id: "500", name: "City of Harbor", detail: "WA" }]);
    expect(await a.findAccounts!("Nowhere")).toEqual([]);
    expect(await a.create!("RFPS_Details", { RFP_Name: "x" })).toEqual({ ok: true, id: "777" });
    const post = calls.find((c) => c.init?.method === "POST" && c.url.pathname.startsWith("/crm/"))!;
    expect(post.url.pathname).toBe("/crm/v8/RFPS_Details");
    expect(JSON.parse(String(post.init?.body))).toEqual({ data: [{ RFP_Name: "x" }] });
  });

  it("adds a note to one record with a POST to its Notes, and says why the CRM refused one (D-179)", async () => {
    const { f, calls } = fetcher((url, init) => {
      if (init?.method === "POST" && url.pathname === "/crm/v8/RFPS_Details/900/Notes") return { status: 201, body: { data: [{ code: "SUCCESS", details: { id: "4400" } }] } };
      return { status: 400, body: { data: [{ code: "INVALID_DATA", details: { api_name: "id" } }] } };
    });
    const a = zohoAdapter({ env: ENV, fetch: f });
    expect(await a.addNote!("RFPS_Details", "900", { title: "Go/no-go summary, Oct 9", body: "Pursue." })).toEqual({ ok: true, id: "4400" });
    const post = calls.find((c) => c.url.pathname.endsWith("/Notes"))!;
    expect(JSON.parse(String(post.init?.body))).toEqual({ data: [{ Note_Title: "Go/no-go summary, Oct 9", Note_Content: "Pursue." }] });
    expect(await a.addNote!("Deals", "1", { title: "x", body: "y" })).toEqual({ ok: false, message: "INVALID_DATA on id" });
  });

  it("says which field the CRM refused on a create", async () => {
    const { f } = fetcher(() => ({ status: 400, body: { data: [{ code: "MANDATORY_NOT_FOUND", details: { api_name: "RFP_Contact" } }] } }));
    expect(await zohoAdapter({ env: ENV, fetch: f }).create!("RFPS_Details", {})).toEqual({ ok: false, message: "MANDATORY_NOT_FOUND on RFP_Contact" });
  });
});

describe("finding an RFP record by name (D-180)", () => {
  it("escapes the name for the CRM's criteria and gives each record's account", async () => {
    let seen = "";
    const f = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth/v2/token")) return new Response(JSON.stringify({ access_token: "t", api_domain: "https://api.example", expires_in: 3600 }), { status: 200 });
      seen = url.searchParams.get("criteria") ?? "";
      return new Response(JSON.stringify({ data: [{ id: "900", RFP_Name: "City (North), RFP", Client_Prospect_Name: { id: "500", name: "City" } }] }), { status: 200 });
    }) as typeof fetch;
    expect(await zohoAdapter({ env: ENV, fetch: f }).findRfps!("City (North), RFP")).toEqual([{ id: "900", name: "City (North), RFP", detail: "500" }]);
    expect(seen).toBe("(RFP_Name:equals:City \\(North\\)\\, RFP)");
  });
});
