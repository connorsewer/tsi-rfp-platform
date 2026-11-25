import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { intake_events, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { intakeDetail } from "@/lib/intake/intake";
import { parseCsv, plainText } from "./csv";
import { matchNotice } from "./match";
import { packageFor } from "./package";
import { canadaBuysNotice } from "./sources/canadabuys";
import { samBuyer, samNotice, samSource } from "./sources/sam";
import { openTenders, seaoSource, weeklyFiles } from "./sources/seao";
import type { PortalNotice, PortalSource } from "./types";
import { applyPortalWatch, lastPortalWatch, MAX_PER_RUN, MAX_RETRIES, planPortalWatch, portalWatchStarted, readSince, retrySources, tickPortalWatch, watchDue } from "./watch";
import { taskHealth } from "@/lib/shell/background-health";
import type { AiGateway } from "@/lib/ai-gateway/contracts";

const notice = (o: Partial<PortalNotice> = {}): PortalNotice => ({
  source: "nyc_city_record",
  notice_id: "n1",
  solicitation_number: null,
  title: "Debt Collection Services",
  description: "",
  buyer: "New York City Finance",
  office: null,
  contact: null,
  posted: "2026-09-24",
  due: "2026-10-30T15:00:00.000",
  notice_type: "Competitive Sealed Proposals",
  rfx_type: "rfp",
  codes: {},
  set_aside: null,
  set_aside_label: null,
  url: "https://example.test/n1",
  documents: [],
  country: "US",
  ...o,
});

describe("parseCsv", () => {
  it("reads quoted cells with commas, quotes and line breaks, and drops a BOM", () => {
    const rows = parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\n1,2\n');
    expect(rows).toEqual([
      { a: "x, y", b: 'say "hi"\nthere' },
      { a: "1", b: "2" },
    ]);
  });
  it("strips HTML to text", () => {
    expect(plainText("<p>One &amp; <b>two</b></p><p>three</p>")).toBe("One & two\nthree");
  });
});

describe("matchNotice (D-143 saved searches)", () => {
  it("keeps a collections notice on its title", () => {
    const m = matchNotice(notice());
    expect(m).toMatchObject({ line_of_business: "ARM", search: "Collections" });
    expect(m!.matched).toContain("debt collection");
  });
  it("keeps a notice on a NAICS code alone", () => {
    expect(matchNotice(notice({ title: "Services for the Bureau", codes: { naics: ["561440"] } }))?.matched).toEqual(["NAICS 561440"]);
  });
  it("never reads waste collection as collections", () => {
    expect(matchNotice(notice({ title: "Solid Waste Collection Services" }))).toBeNull();
    expect(matchNotice(notice({ title: "Residential Garbage Collection Services" }))).toBeNull();
  });
  it("drops construction and equipment, however the rest reads", () => {
    expect(matchNotice(notice({ title: "Construction of a 311 Call Center" }))).toBeNull();
  });
  it("needs more than one passing mention in a description", () => {
    expect(matchNotice(notice({ title: "Janitorial Services", description: "Clean the call center twice a week." }))).toBeNull();
  });
  it("makes a hospital's collections healthcare revenue cycle work", () => {
    expect(matchNotice(notice({ title: "Post Acute Care Debt Collection Services", buyer: "New York City NYC Health + Hospitals" }))).toMatchObject({ line_of_business: "HCRCM" });
  });
  it("reads contact centers and French notices", () => {
    expect(matchNotice(notice({ title: "After-Hours Answering Services", buyer: "City of Modesto" }))?.line_of_business).toBe("CXBPO");
    expect(matchNotice(notice({ title: "Services d'agence de recouvrement", buyer: "Ville de Québec" }))?.line_of_business).toBe("ARM");
  });
  it("reads Quebec's French tenders and leaves out their look-alikes (D-146)", () => {
    expect(matchNotice(notice({ title: "SERVICES DE COLLECTION DE CRÉANCES", buyer: "Université Concordia" }))?.line_of_business).toBe("ARM");
    expect(matchNotice(notice({ title: "Service de recouvrement des comptes impayés", buyer: "Centre de services scolaire de Laval" }))?.line_of_business).toBe("ARM");
    expect(matchNotice(notice({ title: "Huissiers", codes: { unspsc: ["84101704"] } }))?.line_of_business).toBe("ARM");
    expect(matchNotice(notice({ title: "Services de recouvrement : logiciel infonuagique" }))).toBeNull();
    expect(matchNotice(notice({ title: "Solution infonuagique de découverte pour les collections des Bibliothèques" }))).toBeNull();
  });
  it("reads student loan administration as loan servicing", () => {
    expect(matchNotice(notice({ title: "Student Loan Servicing Support" }))?.line_of_business).toBe("LOAN_SERVICING");
  });
  it("keeps only debt collection from Canada, whoever the buyer", () => {
    const ca = (o: Partial<PortalNotice>) => notice({ country: "CA", source: "canadabuys", ...o });
    expect(matchNotice(ca({ title: "Canada Student Financial Assistance (CSFA) Program - Request for Information (RFI)" }))).toBeNull();
    expect(matchNotice(ca({ title: "After-Hours Answering Services" }))).toBeNull();
    expect(matchNotice(ca({ title: "Service d'un centre d'appel en dehors des heures de bureau" }))).toBeNull();
    expect(matchNotice(ca({ title: "Collection Agency Services", buyer: "Alberta Health Services" }))).toMatchObject({ line_of_business: "ARM", search: "Collections" });
  });
});

describe("portal readers", () => {
  it("names a SAM.gov buyer by its department and office", () => {
    expect(samBuyer("VETERANS AFFAIRS, DEPARTMENT OF.VETERANS AFFAIRS, DEPARTMENT OF.244-NETWORK CONTRACT OFFICE 4 (36C244)")).toEqual({
      buyer: "Department of Veterans Affairs",
      office: "244-Network Contract Office 4 (36C244)",
    });
    expect(samBuyer("TREASURY, DEPARTMENT OF THE.BUREAU OF THE FISCAL SERVICE").buyer).toBe("Department of the Treasury");
  });
  it("reads a SAM.gov row, set-aside and codes included", () => {
    const n = samNotice({ noticeId: "abc", title: "Third Party Collections", type: "Sources Sought", typeOfSetAside: "SDVOSBC", typeOfSetAsideDescription: "Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)", naicsCode: "561440", postedDate: "2026-09-24", fullParentPathName: "DEFENSE HEALTH AGENCY (DHA)" });
    expect(n).toMatchObject({ rfx_type: "sources_sought", set_aside: "SDVOSBC", codes: { naics: ["561440"] }, url: "https://sam.gov/opp/abc/view", buyer: "Defense Health Agency (DHA)" });
  });
  it("won't read SAM.gov without a key, and says so", async () => {
    delete process.env.SAM_API_KEY;
    const s = samSource(() => Promise.reject(new Error("no call")));
    expect(s.missing()).toMatch(/SAM_API_KEY/);
    await expect(s.read(new Date(), new Date())).rejects.toThrow(/SAM_API_KEY/);
  });
  it("pages SAM.gov and keeps only notices that invite a response", async () => {
    process.env.SAM_API_KEY = "k";
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ totalRecords: 2, opportunitiesData: [{ noticeId: "a", title: "Collections", type: "Solicitation", postedDate: "2026-09-24" }, { noticeId: "b", title: "Collections", type: "Award Notice", postedDate: "2026-09-24" }] }));
    }) as unknown as typeof fetch;
    const out = await samSource(fake).read(new Date("2026-09-23T00:00:00Z"), new Date("2026-09-25T00:00:00Z"));
    expect(out.map((n) => n.notice_id)).toEqual(["a"]);
    expect(urls[0]).toContain("postedFrom=09%2F23%2F2026");
    delete process.env.SAM_API_KEY;
  });
  it("reads a CanadaBuys row in both languages", () => {
    const n = canadaBuysNotice({
      "referenceNumber-numeroReference": "cb-1",
      "title-titre-eng": "Collection Agency Services",
      "title-titre-fra": "Services d'agence de recouvrement",
      "contractingEntityName-nomEntitContractante-eng": "Canada Post Corporation",
      "publicationDate-datePublication": "2026-09-24",
      "tenderClosingDate-appelOffresDateCloture": "2026-10-20T14:00:00",
      "noticeType-avisType-eng": "Request for Proposal",
      unspsc: "*84141600\n*80161500",
      "attachment-piecesJointes-eng": "https://a.test/1.pdf\nhttps://a.test/2.pdf",
    });
    expect(n).toMatchObject({ rfx_type: "rfp", country: "CA", codes: { unspsc: ["84141600", "80161500"] }, documents: ["https://a.test/1.pdf", "https://a.test/2.pdf"], url: "https://canadabuys.canada.ca/en/tender-opportunities/tender-notice/cb-1" });
    expect(n.description).toContain("recouvrement");
  });
});

describe("SEAO (D-146)", () => {
  const now = new Date("2026-09-25T12:00:00Z");
  const release = (over: Record<string, unknown> = {}, tender: Record<string, unknown> = {}) => ({
    ocid: "ocds-1",
    date: "2026-09-15T10:00:00-04:00",
    tag: ["tender"],
    buyer: { name: "Université Concordia. " },
    tender: {
      id: "C-26-001",
      title: "SERVICES DE COLLECTION DE CRÉANCES",
      status: "active",
      procurementMethodDetails: "Avis d’appel d’offres",
      tenderPeriod: { startDate: "2026-09-15T10:00:00-04:00", endDate: "2026-10-15T14:00:00-04:00" },
      items: [{ description: "S19 - Services financiers", classification: { id: "84101704", description: "Services de recouvrement de dette" } }],
      documents: [{ url: "https://seao.gouv.qc.ca/avis-resultat-recherche/consulter?ItemId=x" }],
      ...tender,
    },
    ...over,
  });
  it("reads the weekly files of the last four weeks, oldest first", () => {
    const files = weeklyFiles(
      [
        { name: "hebdo_20260914_20260920.json", url: "u4" },
        { name: "mensuel_20260801_20260831.json", url: "m" },
        { name: "hebdo_20260817_20260823.json", url: "u0" },
        { name: "hebdo_20260831_20260906.json", url: "u2" },
      ],
      now,
    );
    expect(files.map((f) => f.url)).toEqual(["u2", "u4"]);
  });
  it("keeps open tenders, the latest release of each, as notices", () => {
    const out = openTenders([release(), release({ date: "2026-09-18T10:00:00-04:00", tag: ["tenderUpdate"] }, { title: "Services de recouvrement de créances (addenda)" }), release({ ocid: "closed" }, { tenderPeriod: { endDate: "2026-09-20T14:00:00-04:00" } }), release({ ocid: "award", tag: ["award"] })], now);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ source: "seao", notice_id: "ocds-1", solicitation_number: "C-26-001", buyer: "Université Concordia", title: "Services de recouvrement de créances (addenda)", country: "CA", codes: { unspsc: ["84101704"] }, posted: "2026-09-15" });
    expect(out[0]!.description).toContain("Services de recouvrement de dette");
  });
  it("reads the dataset, then each week's file", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      if (url.includes("package_show")) return new Response(JSON.stringify({ result: { resources: [{ name: "hebdo_20260914_20260920.json", url: "https://d.test/w.json" }] } }));
      return new Response(JSON.stringify({ releases: [release()] }));
    }) as unknown as typeof fetch;
    const out = await seaoSource(fake).read(now, now);
    expect(urls).toHaveLength(2);
    expect(out.map((n) => n.notice_id)).toEqual(["ocds-1"]);
  });
  it("says a Quebec tender is in French", () => {
    const [n] = openTenders([release()], now);
    const p = packageFor(n!, matchNotice(n!)!, { bids: [], questionnaires: [] }, now);
    expect(p.entity).toBe("TSI_CANADA");
    expect(p.watch.join(" ")).toMatch(/French/);
  });
});

describe("packageFor", () => {
  const history = { bids: [], questionnaires: [] };
  const now = new Date("2026-09-25T12:00:00Z");
  it("says why it came in and what to check", () => {
    const n = notice({ due: "2026-09-30T15:00:00Z", set_aside: "SBA", set_aside_label: "Total Small Business Set-Aside (FAR 19.5)", rfx_type: "sources_sought" });
    const p = packageFor(n, matchNotice(n)!, history, now);
    expect(p.why[0]).toBe("Matched the Collections search (ARM) on “debt collection” and “collection services”.");
    expect(p.watch.join(" ")).toMatch(/in 5 days/);
    expect(p.watch.join(" ")).toMatch(/cannot bid as the prime/);
    expect(p.watch.join(" ")).toMatch(/not for a priced proposal/);
  });
  it("names VetVantage on a veteran set-aside, TSI Canada on a Canadian buyer", () => {
    const vet = notice({ set_aside: "SDVOSBC", set_aside_label: "SDVOSB Set-Aside" });
    expect(packageFor(vet, matchNotice(vet)!, history, now).why.join(" ")).toMatch(/VetVantage/);
    const ca = notice({ country: "CA", source: "canadabuys" });
    const p = packageFor(ca, matchNotice(ca)!, history, now);
    expect(p.entity).toBe("TSI_CANADA");
    expect(p.why.join(" ")).toMatch(/TSI Canada/);
  });
  it("names TSI's own record with the buyer", () => {
    const bid = { rfp_id: "r1", rfp_name: "Collections", issuer_name: "New York City Finance", entity: "TSI" as const, line_of_business: "ARM" as const, rfx_type: "rfp" as const, sector: null, final_outcome: "won" as const, reason: null, what_to_change: null };
    const n = notice();
    const p = packageFor(n, matchNotice(n)!, { bids: [bid], questionnaires: [] }, now);
    expect(p.why).toContain("TSI has bid to New York City Finance before: 1 won, 0 lost.");
    expect(p.fit_at_import).toMatch(/New York City Finance 1 won/);
  });
});

describe("the watch (D-143)", () => {
  let db: Db;
  beforeEach(() => {
    process.env.INTAKE_STAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-stage-"));
    db = openDb(":memory:");
  });
  const source = (notices: PortalNotice[], fail?: string): PortalSource => ({
    id: "nyc_city_record",
    name: "NYC City Record",
    home: "https://example.test",
    missing: () => null,
    read: async () => {
      if (fail) throw new Error(fail);
      return notices;
    },
  });
  const now = new Date("2026-09-25T12:00:00Z");

  it("adds matching notices to Intake with their package, and skips the rest", async () => {
    const plan = await planPortalWatch(db, [source([notice(), notice({ notice_id: "n2", title: "Park Snack Bar Concession" }), notice({ notice_id: "n3", due: "2026-09-01T00:00:00Z" })])], now);
    expect(plan.sources[0]).toMatchObject({ read: 3, matched: 2 });
    expect(plan.add).toHaveLength(1);
    expect(plan.skipped.closed).toBe(1);
    expect(portalWatchStarted(db)).toBe(false);

    const ids = applyPortalWatch(db, plan, { id: "nikki.parker", type: "user" }, now);
    expect(ids).toHaveLength(1);
    const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, ids[0]!)).get()!;
    expect(row).toMatchObject({ source_channel: "portal_notification", sender_name: "New York City Finance", subject_line: "Debt Collection Services", raw_message_reference: "portal:nyc_city_record:n1", classification: "unclassified", review_outcome: null });
    const detail = intakeDetail(db, ids[0]!);
    expect(detail.portal?.why[0]).toMatch(/Collections search/);
    expect(detail.notes).toContain("Buyer: New York City Finance");
    expect(portalWatchStarted(db)).toBe(true);

    // The same notice again is already in Intake.
    const again = await planPortalWatch(db, [source([notice()])], now);
    expect(again.add).toHaveLength(0);
    expect(again.skipped.already_in_intake).toBe(1);
  });

  it("leaves out a notice that is already an RFP", async () => {
    db.insert(rfp_opportunities).values({ rfp_name: "NYC DOF Collections", issuer_name: "NYC Department of Finance", solicitation_number: "836-26-001" }).run();
    const plan = await planPortalWatch(db, [source([notice({ solicitation_number: "836 26 001" })])], now);
    expect(plan.add).toHaveLength(0);
    expect(plan.skipped.already_an_rfp).toBe(1);
  });

  it("caps a run, surest first, and records a portal that couldn't be read", async () => {
    const many = Array.from({ length: MAX_PER_RUN + 3 }, (_, i) => notice({ notice_id: `m${i}`, title: i === 7 ? "Debt Collection Services for Delinquent Accounts" : "Debt Collection Services" }));
    const plan = await planPortalWatch(db, [source(many), { ...source([], "NYC Open Data answered 503."), id: "canadabuys", name: "CanadaBuys" }], now);
    expect(plan.add).toHaveLength(MAX_PER_RUN);
    expect(plan.add[0]!.notice.notice_id).toBe("m7");
    expect(plan.skipped.over_cap).toBe(3);
    expect(plan.sources[1]!.error).toMatch(/503/);
    applyPortalWatch(db, plan, { id: "portals.watch", type: "system" }, now);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "portal_watch.ran")).get()!;
    expect(ev.reason).toBe(`${MAX_PER_RUN} added to Intake`);
  });

  it("runs each morning once started, and reads from the last run", async () => {
    expect(watchDue(db, now)).toBe(false);
    expect(readSince(db, now).toISOString()).toBe("2026-09-22T12:00:00.000Z");
    applyPortalWatch(db, await planPortalWatch(db, [source([])], now), { id: "nikki.parker", type: "user" }, new Date("2026-09-24T15:00:00Z"));
    expect(watchDue(db, new Date("2026-09-25T09:00:00Z"))).toBe(false);
    // 6 a.m. Chicago (D-164): 11:00 UTC in daylight time, so 10:30 UTC is still too early.
    expect(watchDue(db, new Date("2026-09-25T10:30:00Z"))).toBe(false);
    expect(watchDue(db, new Date("2026-09-25T11:00:00Z"))).toBe(true);
    expect(watchDue(db, now)).toBe(true);
    expect(readSince(db, now).toISOString()).toBe("2026-09-23T15:00:00.000Z");
    applyPortalWatch(db, await planPortalWatch(db, [source([])], now), { id: "portals.watch", type: "system" }, now);
    expect(watchDue(db, new Date("2026-09-25T20:00:00Z"))).toBe(false);
  });
  // A portal the morning could not read is read again on the next ticks, alone, until it works.
  describe("a portal that failed this morning", () => {
    const gateway = {} as AiGateway;
    const reads: Record<string, string[]> = {};
    const portal = (id: PortalSource["id"], name: string, failing: () => string | null): PortalSource => ({
      id,
      name,
      home: "https://example.test",
      missing: () => null,
      read: async (since) => {
        (reads[id] ??= []).push(since.toISOString());
        const fail = failing();
        if (fail) throw new Error(fail);
        return [];
      },
    });
    let nycDown = false;
    const sources = () => [portal("sam", "SAM.gov", () => null), portal("nyc_city_record", "NYC City Record", () => (nycDown ? "NYC Open Data answered 503." : null))];
    beforeEach(async () => {
      for (const k of Object.keys(reads)) delete reads[k];
      nycDown = false;
      applyPortalWatch(db, await planPortalWatch(db, sources(), new Date("2026-09-24T15:00:00Z")), { id: "nikki.parker", type: "user" }, new Date("2026-09-24T15:00:00Z"));
      for (const k of Object.keys(reads)) delete reads[k];
    });

    it("reads only that portal again on the next tick, and the stall clears when it works", async () => {
      nycDown = true;
      await tickPortalWatch(db, gateway, new Date("2026-09-25T11:00:00Z"), sources());
      expect(taskHealth(db, "portal_watch")?.failing_since).toBe("2026-09-25T11:00:00.000Z");
      // A restart's first tick, a minute later, does not read it again so soon.
      expect(await tickPortalWatch(db, gateway, new Date("2026-09-25T11:10:00Z"), sources())).toBeNull();
      expect(reads.nyc_city_record).toHaveLength(1);
      expect(retrySources(db, new Date("2026-09-25T11:30:00Z"))).toEqual(["nyc_city_record"]);

      nycDown = false;
      await tickPortalWatch(db, gateway, new Date("2026-09-25T11:30:00Z"), sources());
      expect(reads.sam).toHaveLength(1);
      expect(reads.nyc_city_record).toHaveLength(2);
      expect(taskHealth(db, "portal_watch")).toMatchObject({ failing_since: null, failures: 0 });
      // Settings shows every portal as the day ended: SAM.gov from the morning, NYC from the retry.
      expect(lastPortalWatch(db)!.sources.map((s) => [s.id, s.error])).toEqual([
        ["sam", null],
        ["nyc_city_record", null],
      ]);

      // Nothing left to read again today.
      expect(await tickPortalWatch(db, gateway, new Date("2026-09-25T12:00:00Z"), sources())).toBeNull();
      expect(reads.nyc_city_record).toHaveLength(2);
    });

    it("stops after MAX_RETRIES tries, and never after 6 p.m.", async () => {
      nycDown = true;
      await tickPortalWatch(db, gateway, new Date("2026-09-25T11:00:00Z"), sources());
      for (let i = 1; i <= MAX_RETRIES + 2; i++) await tickPortalWatch(db, gateway, new Date(Date.parse("2026-09-25T11:00:00Z") + i * 30 * 60_000), sources());
      expect(reads.nyc_city_record).toHaveLength(1 + MAX_RETRIES);
      expect(reads.sam).toHaveLength(1);
      expect(taskHealth(db, "portal_watch")?.failing_since).toBe("2026-09-25T11:00:00.000Z");

      // 6 p.m. Chicago is 23:00 UTC in daylight time: a morning that failed late gets no evening try.
      const late = openDb(":memory:");
      applyPortalWatch(late, await planPortalWatch(late, sources(), new Date("2026-09-25T22:40:00Z")), { id: "nikki.parker", type: "user" }, new Date("2026-09-25T22:40:00Z"));
      expect(retrySources(late, new Date("2026-09-25T23:10:00Z"))).toEqual([]);
    });

    it("reads a portal from its own last good read, so two failed mornings lose nothing", async () => {
      nycDown = true;
      await tickPortalWatch(db, gateway, new Date("2026-09-25T11:00:00Z"), sources());
      for (let i = 1; i <= MAX_RETRIES; i++) await tickPortalWatch(db, gateway, new Date(Date.parse("2026-09-25T11:00:00Z") + i * 30 * 60_000), sources());
      await tickPortalWatch(db, gateway, new Date("2026-09-26T11:00:00Z"), sources());
      for (const k of Object.keys(reads)) delete reads[k];
      nycDown = false;
      await tickPortalWatch(db, gateway, new Date("2026-09-27T11:00:00Z"), sources());
      // SAM.gov read fine yesterday morning; NYC last read fine on the person's run, 09-24 15:00.
      expect(reads.sam).toEqual(["2026-09-25T11:00:00.000Z"]);
      expect(reads.nyc_city_record).toEqual(["2026-09-23T15:00:00.000Z"]);
      expect(readSince(db, new Date("2026-09-28T11:00:00Z"), "nyc_city_record").toISOString()).toBe("2026-09-26T11:00:00.000Z");
    });

    it("reads the whole week for a portal down longer than that", async () => {
      nycDown = true;
      for (let d = 25; d <= 30; d++) await tickPortalWatch(db, gateway, new Date(`2026-09-${d}T11:00:00Z`), sources());
      for (let d = 1; d <= 5; d++) await tickPortalWatch(db, gateway, new Date(`2026-10-0${d}T11:00:00Z`), sources());
      expect(readSince(db, new Date("2026-10-06T11:00:00Z"), "nyc_city_record").toISOString()).toBe("2026-09-29T11:00:00.000Z");
      expect(readSince(db, new Date("2026-10-06T11:00:00Z"), "sam").toISOString()).toBe("2026-10-04T11:00:00.000Z");
    });

    it("reads a portal that never read well from where the first run began", async () => {
      nycDown = true;
      // The person's first run, 09-24 15:00, asked NYC for three days back; NYC has not read since.
      const fresh = openDb(":memory:");
      applyPortalWatch(fresh, await planPortalWatch(fresh, sources(), new Date("2026-09-24T15:00:00Z")), { id: "nikki.parker", type: "user" }, new Date("2026-09-24T15:00:00Z"));
      for (let d = 25; d <= 26; d++) await tickPortalWatch(fresh, gateway, new Date(`2026-09-${d}T11:00:00Z`), sources());
      expect(readSince(fresh, new Date("2026-09-27T11:00:00Z"), "nyc_city_record").toISOString()).toBe("2026-09-21T15:00:00.000Z");
    });

    it("shows who ran the morning, not the retry", async () => {
      nycDown = true;
      const morning = new Date("2026-09-25T13:00:00Z");
      applyPortalWatch(db, await planPortalWatch(db, sources(), morning), { id: "nikki.parker", type: "user" }, morning);
      nycDown = false;
      await tickPortalWatch(db, gateway, new Date("2026-09-25T13:30:00Z"), sources());
      expect(lastPortalWatch(db)).toMatchObject({ at: "2026-09-25T13:00:00.000Z", actor_type: "user" });
      expect(lastPortalWatch(db)!.sources.every((s) => !s.error)).toBe(true);
    });

    it("does not read again a portal that lost its key after failing", async () => {
      nycDown = true;
      await tickPortalWatch(db, gateway, new Date("2026-09-25T11:00:00Z"), sources());
      const keyless = sources().map((s) => (s.id === "nyc_city_record" ? { ...s, missing: () => "Needs a key" } : s));
      await tickPortalWatch(db, gateway, new Date("2026-09-25T11:30:00Z"), [keyless[0]!, keyless[1]!]);
      expect(retrySources(db, new Date("2026-09-25T12:00:00Z"))).toEqual([]);
    });
  });
});

