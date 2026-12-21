import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { artifactLibraryStates, documentsToRenew } from "@/lib/library/artifact-match";
import { attachLibraryDocument } from "@/lib/library/artifacts";
import { attachFilePreview } from "@/lib/extract/requirement-previews";
import { addFact } from "@/lib/facts/stewardship";
import { rechecksDue } from "@/lib/library/review-cadence";
import { tsiDay, teamDay } from "./days";

/**
 * A stored day is read on the clock it was written on (D-164). A day from `toISOString()` is the day
 * in UTC, which turns over at 7 PM Eastern, so a document read as expired, or a fact stamped as of
 * tomorrow, for the last five hours of every Eastern day.
 */
const SERVER_ZONES = ["UTC", "Asia/Tokyo", "America/New_York"];
const saved = process.env.TZ;
afterEach(() => {
  if (saved === undefined) delete process.env.TZ;
  else process.env.TZ = saved;
  vi.useRealTimers();
});
function inEveryZone<T>(read: () => T): T[] {
  return SERVER_ZONES.map((tz) => {
    process.env.TZ = tz;
    return read();
  });
}

// Fri Nov 7 2026, Eastern standard time (UTC-5), Central (UTC-6).
const EASTERN_EVENING = new Date("2026-11-08T02:00:00.000Z"); // 9 PM Eastern, 8 PM Central, Nov 7; Nov 8 in UTC
const BETWEEN = new Date("2026-11-08T05:30:00.000Z"); // 12:30 AM Eastern Nov 8, 11:30 PM Central Nov 7

describe("tsiDay and teamDay", () => {
  it("name the day on TSI's clock and the team's, never the server's or UTC's", () => {
    for (const r of inEveryZone(() => ({ tsiEvening: tsiDay(EASTERN_EVENING), teamEvening: teamDay(EASTERN_EVENING), tsiBetween: tsiDay(BETWEEN), teamBetween: teamDay(BETWEEN) }))) {
      expect(r).toEqual({ tsiEvening: "2026-11-07", teamEvening: "2026-11-07", tsiBetween: "2026-11-08", teamBetween: "2026-11-07" });
    }
  });
});

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Days RFP", issuer_name: "Issuer", lifecycle_state: "drafting", line_of_business: "OTHER" }).returning().get();
  const req = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of Insurance" }).returning().get();
  const doc = db
    .insert(S.content_items)
    .values({
      title: "COI - TSI - exp 2026-11-07",
      content_type: "attachment",
      content_text_or_reference: "COI",
      content_hash: "COI",
      trust_status: "imported_unreviewed",
      origin: "document_library",
      metadata: { entity: "TSI", superseded_by: null, doc_type: "insurance_certificate", valid_through: "2026-11-07" },
    })
    .returning()
    .get();
  return { db, rfp, req, doc };
}

/** What each surface says of one document good through Nov 7: Requirements, the renew list, the attach preview, the attach act. */
function states(now: Date) {
  const { db, rfp, req, doc } = seed();
  const ids = { rfp_id: rfp.rfp_id, required_artifact_id: req.required_artifact_id, content_item_id: doc.content_item_id };
  // Read before the attach, which changes what Requirements suggests.
  const requirements = artifactLibraryStates(db, rfp.rfp_id, now)[0].suggestion?.state ?? "none";
  const renew = documentsToRenew(db, now).find((d) => d.content_item_id === doc.content_item_id)?.state;
  const preview = attachFilePreview(db, ids, now);
  const attached = attachLibraryDocument(db, { ...ids, actor_id: "nikki.parker" }, now);
  return {
    requirements,
    renew,
    previewSaysExpired: JSON.stringify(preview).includes("expired on"),
    attachSaysExpired: attached.message.includes("expired on"),
  };
}

describe("a document good through a day", () => {
  it("is still good that evening after 7 PM Eastern, on every surface", () => {
    for (const r of inEveryZone(() => states(EASTERN_EVENING))) expect(r).toEqual({ requirements: "expiring", renew: "expiring", previewSaysExpired: false, attachSaysExpired: false });
  });

  it("has expired on every surface once the Eastern day is over, even while it is still that day in Central", () => {
    for (const r of inEveryZone(() => states(BETWEEN))) expect(r).toEqual({ requirements: "expired", renew: "expired", previewSaysExpired: true, attachSaysExpired: true });
  });
});

describe("a fact added in the evening", () => {
  it("is as of that Eastern day, not tomorrow", () => {
    for (const as_of of inEveryZone(() => {
      const db = openDb(":memory:");
      // addFact reads the clock itself; pin it to the evening.
      vi.useFakeTimers({ now: EASTERN_EVENING, toFake: ["Date"] });
      const added = addFact(db, { label: "Uptime", value_text: "99.9%", where: "Ops report", owner_id: null, actor_id: "connor.laughlin" });
      vi.useRealTimers();
      return added.ok ? db.select().from(S.facts_registry).where(eq(S.facts_registry.fact_id, added.fact_id!)).get()?.as_of : null;
    }))
      expect(as_of).toBe("2026-11-07");
  });
});

describe("a recheck due on a day", () => {
  function overdue(now: Date) {
    const db = openDb(":memory:");
    const add = (title: string, next_review_due_at: string) =>
      db.insert(S.content_items).values({ title, content_type: "fact", content_text_or_reference: title, content_hash: title, origin: "kb_wiki", trust_status: "approved_trusted", next_review_due_at }).run();
    // A picked day, as the library stores one (recheck-day.ts): midday UTC.
    add("Picked day", "2026-11-07T12:00:00.000Z");
    // 10 PM Eastern on Nov 6: Nov 7 in UTC.
    add("Late instant", "2026-11-07T03:00:00.000Z");
    return Object.fromEntries(rechecksDue(db, now).map((i) => [i.title, i.overdue]));
  }

  it("reads the due day and today on one Eastern clock", () => {
    for (const r of inEveryZone(() => ({ evening: overdue(EASTERN_EVENING), between: overdue(BETWEEN) }))) {
      expect(r).toEqual({ evening: { "Picked day": false, "Late instant": true }, between: { "Picked day": true, "Late instant": true } });
    }
  });
});

/** Files where an ISO day is arithmetic or a window back from now, never "today". */
const ALLOWED = new Set([
  "src/lib/time/zone.ts",
  "src/lib/time/days.ts",
  "src/lib/format/calendar.ts",
  "src/lib/review/due-choice.ts",
  "src/lib/library/sent-before.ts",
  "src/lib/retrieve/search.ts",
  "src/components/help/help-page.tsx",
]);
const TODAY_FROM_UTC = [
  /\b(?:now|new Date\(\))\.toISOString\(\)\.(?:slice|substring)\(0, ?10\)/,
  /\b(?:now|new Date\(\))\.toISOString\(\)\.split\(["']T["']\)\[0\]/,
  /=\s*\(\w+: Date\)\s*=>\s*\w+\.toISOString\(\)\.(?:slice|substring)\(0, ?10\)/,
  /\b\w*Iso\.(?:slice|substring)\(0, ?10\)/,
  /toLocaleDateString\(["']en-CA["']\)/,
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("today comes from tsiDay or teamDay", () => {
  it("has no day taken from UTC as today", () => {
    const root = process.cwd();
    const found = sources(join(root, "src"))
      .map((path) => relative(root, path))
      .filter((path) => !ALLOWED.has(path) && !path.startsWith("src/lib/portals/sources/"))
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .map((line, i) => (TODAY_FROM_UTC.some((re) => re.test(line)) ? `${path}:${i + 1}` : null))
          .filter((x): x is string => !!x),
      );
    expect(found).toEqual([]);
  });
});
