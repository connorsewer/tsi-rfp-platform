import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, jobs, package_items, portal_checklists, required_artifacts, requirement_reads, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { makeXlsxFixture } from "@/lib/ingest/__fixtures__/make";
import { REQUIREMENT_READ_TIER } from "@/lib/ai-gateway/tasks/requirement-classifier";
import { GenerateError } from "@/lib/ai-gateway/gateway";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { decomposeRequirements, isNoise, NOISE_MAX_WORDS, readSentence, sameKey, withoutLabel } from "./requirements";
import { checkClasses, disagree, parts, rowStarts, shortId, type PassageRow } from "./passage-read";
import { readNote } from "./run";
import { changeRequirementKinds, editRequirement } from "./edit";
import { requirementsView } from "./requirements-view";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { recordEvent } from "@/lib/domain/events";
import { holdingRows, RowsLeaseLost } from "@/lib/chain/rows-lease";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "extract-req-"));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Requirements test", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  return { db, rfp_id: rfp.rfp_id };
}

function addItem(
  db: Db,
  rfp_id: string,
  opts: { name: string; document_type: string; storage_reference?: string; chunks: Array<{ locator_value: string; text: string; locator_type?: "page" | "row" }> },
) {
  const item = db
    .insert(package_items)
    .values({
      rfp_id,
      source_type: "portal_download",
      original_filename: opts.name,
      normalized_display_name: opts.name,
      captured_by: "tester",
      storage_reference: opts.storage_reference ?? `unused/${opts.name}`,
      document_type: opts.document_type,
    })
    .returning()
    .get();
  opts.chunks.forEach((c, i) =>
    db
      .insert(document_chunks)
      .values({
        package_item_id: item.package_item_id,
        rfp_id,
        ordinal: i,
        locator_type: c.locator_type ?? "page",
        locator_value: c.locator_value,
        text: c.text,
        char_count: c.text.length,
      })
      .run(),
  );
  return item.package_item_id;
}

/** A text file on disk the passage reader cuts, as an RFP file. */
function addTextFile(db: Db, rfp_id: string, name: string, text: string, document_type = "solicitation") {
  const file = path.join(tmpDir, `${rfp_id}-${name}`);
  fs.writeFileSync(file, text);
  return db
    .insert(package_items)
    .values({ rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, captured_by: "tester", storage_reference: file, mime_type: "text/plain", document_type })
    .returning()
    .get().package_item_id;
}

const rowsOf = (db: Db, rfp_id: string) => db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
const readsOf = (db: Db, rfp_id: string) => db.select().from(requirement_reads).where(eq(requirement_reads.rfp_id, rfp_id)).all();

const SCOPE = "SCOPE\n\n1. Describe your approach.\n2. Name your tooling.\n";
const scopeClasses = classified([
  passageClass("P1", { kind: "heading", heading_level: 1 }),
  passageClass("P2", { parent: "P1" }),
  passageClass("P3", { parent: "P1" }),
]);

describe("decomposeRequirements", () => {
  it("copies each row's words and the buyer's number from its passage, and accounts for every passage", async () => {
    const { db, rfp_id } = setup();
    const id = addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });

    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");

    expect(r).toMatchObject({ status: "ok", requirements_written: 3, complete: true, disagreements: 0 });
    const rows = rowsOf(db, rfp_id);
    expect(rows.map((x) => [x.kind, x.source_label, x.requirement_text])).toEqual([
      ["heading", null, "SCOPE"],
      ["question", "1", "Describe your approach."],
      ["question", "2", "Name your tooling."],
    ]);
    expect(rows[1].parent_requirement_id).toBe(rows[0].requirement_id);
    expect(rows[1].passage_ids).toHaveLength(1);
    expect(readsOf(db, rfp_id)).toMatchObject([{ package_item_id: id, passage_count: 3, accounted: 3, unaccounted_ids: [], complete: true, by_kind: { heading: 1, question: 2 } }]);
    const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "extraction.requirements_recorded")).get()!;
    expect(event.metadata).toMatchObject({ read: "every passage of RFP.txt", complete: true });
    // The model was shown the passages by id, the buyer's numbers with them, and never asked for words.
    const call = gateway.calls.find((c) => c.task_id === "AI-TASK-036")!;
    expect((call.input as { passage_ids: string[] }).passage_ids).toEqual(["P1", "P2", "P3"]);
    expect(call.prompt.user).toContain("[P2; line 3; list item; no. 1] 1. Describe your approach.");
  });

  it("gives a row the kind a person gave the same words on another RFP, settled, under no second read", async () => {
    const { db, rfp_id } = setup();
    const other = db.insert(rfp_opportunities).values({ rfp_name: "FAU Custodial", issuer_name: "FAU" }).returning().get().rfp_id;
    const row = db.insert(requirements).values({ rfp_id: other, ordinal: 0, requirement_text: "Name your tooling.", normalized_requirement: "Name your tooling.", category: "general", mandatory_level: "mandatory", kind: "question" }).returning().get();
    changeRequirementKinds(db, { rfp_id: other, requirement_ids: [row.requirement_id], kind: "instruction", actor_id: "nikki.parker" });
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });

    await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(rowsOf(db, rfp_id).map((x) => [x.kind, x.requirement_text, x.second_read_kind])).toEqual([
      ["heading", "SCOPE", null],
      ["question", "Describe your approach.", null],
      ["instruction", "Name your tooling.", null],
    ]);
  });

  it("holds carried boilerplate on a row the read would answer, with the read's kind one press away", async () => {
    const { db, rfp_id } = setup();
    const other = db.insert(rfp_opportunities).values({ rfp_name: "FAU Custodial", issuer_name: "FAU" }).returning().get().rfp_id;
    const row = db.insert(requirements).values({ rfp_id: other, ordinal: 0, requirement_text: "Describe your approach.", normalized_requirement: "Describe your approach.", category: "general", mandatory_level: "mandatory", kind: "question" }).returning().get();
    changeRequirementKinds(db, { rfp_id: other, requirement_ids: [row.requirement_id], kind: "boilerplate", actor_id: "nikki.parker" });
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    await decomposeRequirements(db, createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } }), rfp_id, "c1");
    const held = rowsOf(db, rfp_id).find((x) => x.requirement_text === "Describe your approach.")!;
    expect([held.kind, held.second_read_kind]).toEqual(["boilerplate", "question"]);
    const view = requirementsView(db, rfp_id).rows.find((x) => x.id === held.requirement_id)!;
    expect(view).toMatchObject({ reads_differ: "question", taught: [] });
    expect(view.kind_from).toMatch(/^Nikki Parker marked the same words that way on FAU Custodial, /);
  });

  it("adds nothing on a second run over the same file", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });
    await decomposeRequirements(db, gateway, rfp_id, "c1");
    const second = await decomposeRequirements(db, gateway, rfp_id, "c2");
    expect(second).toMatchObject({ requirements_written: 0, already_listed: 3, complete: true });
    expect(rowsOf(db, rfp_id)).toHaveLength(3);
  });

  it("reads a file added while the read ran before it ends, and counts its parts in the progress", async () => {
    const { db, rfp_id } = setup();
    const first = addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const stub = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });
    // Nikki adds a second file on Files while the first one is still being read.
    let second = "";
    const gateway: typeof stub = {
      ...stub,
      generate: async (task, input, o) => {
        if (!second) second = addTextFile(db, rfp_id, "Attachment A.txt", SCOPE.replace("approach", "staffing"));
        return stub.generate(task, input, o);
      },
    };
    const progress: Array<[number, number]> = [];

    const r = await decomposeRequirements(db, gateway, rfp_id, "c1", { onProgress: (done, total) => progress.push([done, total]) });

    expect(r.files.map((f) => f.package_item_id)).toEqual([first, second]);
    expect(r).toMatchObject({ status: "ok", requirements_written: 6, complete: true });
    // Two calls a file (one part each read); the total grows when the added file is found.
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
      [3, 4],
      [4, 4],
      [4, 4],
    ]);
    expect(readsOf(db, rfp_id).map((x) => x.package_item_id).sort()).toEqual([first, second].sort());
  });

  it("reads a file added after the first rows once, as part of the RFP, not again as an addendum", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    addTextFile(db, rfp_id, "Part 2.txt", SCOPE.replace("approach", "plan"));
    const stub = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });
    // Added while the second file is read: the first file's rows are already on the list.
    let late = "";
    const gateway: typeof stub = {
      ...stub,
      generate: async (task, input, o) => {
        if (!late && stub.calls.length === 2) late = addTextFile(db, rfp_id, "Attachment A.txt", SCOPE.replace("approach", "staffing"));
        return stub.generate(task, input, o);
      },
    };
    // The extraction job that runs this read started before the file came.
    db.insert(jobs).values({ kind: "extraction", rfp_id, correlation_id: "c1", status: "running", started_at: new Date(Date.now() - 60_000).toISOString() }).run();
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r.files.map((f) => f.package_item_id)).toContain(late);
    expect(readsOf(db, rfp_id).filter((x) => x.package_item_id === late)).toHaveLength(1);
    expect(addendaToCheck(db, rfp_id)).toEqual([]);
    // A file read by a later read (Read the RFP again) is still an addendum to check.
    const addendum = addTextFile(db, rfp_id, "Addendum 1.txt", SCOPE.replace("approach", "insurance"));
    db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "c2", status: "running", started_at: new Date(Date.now() + 60_000).toISOString() }).run();
    await decomposeRequirements(db, createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } }), rfp_id, "c2");
    expect(addendaToCheck(db, rfp_id).map((a) => a.package_item_id)).toEqual([addendum]);
  });

  it("leaves a file a person already checked as an addendum to the addendum path", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const stub = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });
    let late = "";
    const gateway: typeof stub = {
      ...stub,
      generate: async (task, input, o) => {
        if (!late) {
          late = addTextFile(db, rfp_id, "Addendum 1.txt", SCOPE.replace("approach", "staffing"));
          recordEvent(db, { rfp_id, event_type: "package_item.addendum_checked", actor_type: "user", actor_id: "nikki.parker", correlation_id: `addendum-${late}`, new_state: "checked", related_object_type: "package_item", related_object_id: late, metadata: {} });
        }
        return stub.generate(task, input, o);
      },
    };
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r.files.map((f) => f.package_item_id)).not.toContain(late);
  });

  it("reads only the file it was given when Read this file runs, even if another came in meanwhile", async () => {
    const { db, rfp_id } = setup();
    const only = addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    addTextFile(db, rfp_id, "Attachment A.txt", SCOPE);
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1", { package_item_ids: [only] });
    expect(r.files.map((f) => f.package_item_id)).toEqual([only]);
  });

  it("refuses an answer for a passage it was not given, asks once more, and lists a passage nobody answered as not read", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({
      outputs: { "AI-TASK-036": classified([passageClass("P1", { kind: "heading" }), passageClass("P2"), passageClass("P99")]) },
    });

    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");

    expect(r.complete).toBe(false);
    expect(r.files[0]).toMatchObject({ passages: 3, accounted: 2, unaccounted: 1 });
    expect(gateway.calls.filter((c) => c.task_id === "AI-TASK-036").map((c) => (c.input as { passage_ids: string[] }).passage_ids)).toEqual([["P1", "P2", "P3"], ["P3"]]);
    const [read] = readsOf(db, rfp_id);
    expect(read.unaccounted_ids).toHaveLength(1);
    expect(read.refused).toBeGreaterThan(0);
    expect(rowsOf(db, rfp_id).map((x) => x.requirement_text)).toEqual(["SCOPE", "Describe your approach."]);
    expect(readNote(r)).toBe("; 1 passage not read yet; read again to finish");
  });

  it("lists every passage of a part the model declined as not read, instead of skipping it", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": { status: "cannot_complete_safely", result: null, failure: { reason_code: "other", summary: "x", missing_inputs: [], required_human_action: "x" } } } });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r).toMatchObject({ requirements_written: 0, complete: false, files: [{ passages: 3, accounted: 0, unaccounted: 3 }] });
    // A part that failed whole isn't asked again with the same prompt.
    expect(gateway.calls.filter((c) => c.task_id === "AI-TASK-036")).toHaveLength(1);
  });

  it("reads a part the provider timed out on again in two halves, and leaves a half that fails again not read, never failing the read (D-633)", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", "SCOPE\n\n1. Describe your approach.\n2. Name your tooling.\n3. Describe your staffing.\n");
    const stub = createExtractStubGateway();
    const timedOut = new GenerateError("run-x", "error", "no answer within 180 seconds", "openai");
    // The whole part times out, then the second half times out again; the first half answers.
    const failing = new Set(["P1,P2,P3,P4", "P3,P4"]);
    const gateway: typeof stub = {
      ...stub,
      generate: async (task, input, o) => {
        const ids = (input as { passage_ids?: string[] }).passage_ids?.join(",");
        if (task.id === "AI-TASK-036" && ids && failing.has(ids)) {
          stub.calls.push({ task_id: task.id, input, prompt: task.buildPrompt(input) });
          throw timedOut;
        }
        return stub.generate(task, input, o);
      },
    };

    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");

    expect(stub.calls.filter((c) => c.task_id === "AI-TASK-036").map((c) => (c.input as { passage_ids: string[] }).passage_ids)).toEqual([
      ["P1", "P2", "P3", "P4"],
      ["P1", "P2"],
      ["P3", "P4"],
    ]);
    expect(r).toMatchObject({ status: "ok", complete: false, files: [{ passages: 4, accounted: 2, unaccounted: 2 }] });
    expect(rowsOf(db, rfp_id).map((x) => x.requirement_text)).toEqual(["SCOPE", "Describe your approach."]);
    expect(readNote(r)).toBe("; 2 passages not read yet; read again to finish");
  });

  describe("several calls at once (D-635)", () => {
    // Three files, each long enough for several parts, with a heading every 100 lines, so a part often starts under a
    // heading only the part before it found.
    const longFile = (name: string) =>
      Array.from({ length: 260 }, (_, i) => (i % 100 === 0 ? `\n${name.toUpperCase()} SECTION ${i / 100 + 1}\n` : `${i}. ${name} question ${i}.`)).join("\n");
    // The first read calls a SECTION line a heading, and names as each passage's parent the last heading it can see:
    // one in force above the part, or one in it.
    const byHeadings = (input: unknown) => {
      const { passage_ids, passages } = input as { passage_ids: string[]; passages: { text: string } };
      const heading = new Set<string>();
      let last: string | null = null;
      const parentOf = new Map<string, string | null>();
      for (const line of passages.text.split("\n")) {
        const above = /^\[(P\d+); heading level \d\]/.exec(line);
        if (above) last = above[1];
        const m = /^\[(P\d+); /.exec(line);
        if (!m) continue;
        if (/ SECTION \d+$/.test(line)) {
          heading.add(m[1]);
          last = m[1];
        } else parentOf.set(m[1], last);
      }
      return classified(passage_ids.map((id) => (heading.has(id) ? passageClass(id, { kind: "heading", heading_level: 1 }) : passageClass(id, { parent: parentOf.get(id) ?? null }))));
    };

    async function readThree(partsAtOnce: number) {
      const { db, rfp_id } = setup();
      const names = ["Alpha", "Bravo", "Charlie"];
      const files = names.map((n) => addTextFile(db, rfp_id, `${n}.txt`, longFile(n)));
      const stub = createExtractStubGateway({ outputs: { "AI-TASK-036": byHeadings } });
      let running = 0;
      let most = 0;
      const gateway: typeof stub = {
        ...stub,
        generate: async (task, input, o) => {
          most = Math.max(most, ++running);
          // A call waits a few turns of the event loop for the others the lanes let start, so the read fills them.
          for (let turn = 0; turn < 20 && running < partsAtOnce; turn++) await new Promise((r) => setImmediate(r));
          most = Math.max(most, running);
          // The first file answers slowest, so the other files' reads finish first.
          const first = (input as { passages: { source_object_id: string } }).passages.source_object_id === files[0];
          await new Promise((r) => setTimeout(r, first ? 12 : task.id === "AI-TASK-036" ? 4 : 1));
          running--;
          return stub.generate(task, input, o);
        },
      };
      const r = await decomposeRequirements(db, gateway, rfp_id, "c1", { partsAtOnce });
      const rows = rowsOf(db, rfp_id);
      const textOf = new Map(rows.map((x) => [x.requirement_id, x.requirement_text]));
      return {
        r,
        most,
        calls: stub.calls,
        files,
        rows: rows.map((x) => [x.ordinal, x.kind, x.requirement_text, x.parent_requirement_id ? textOf.get(x.parent_requirement_id) : null, x.source_label, x.second_read_kind]),
      };
    }

    it("writes exactly the rows a one-at-a-time read writes, in the same order, with no more calls running than allowed", async () => {
      const one = await readThree(1);
      const four = await readThree(4);

      expect(one.most).toBe(1);
      expect(four.most).toBe(4);
      expect(four.rows).toEqual(one.rows);
      expect(four.r).toMatchObject({ status: "ok", complete: true, requirements_written: one.r.requirements_written, windows: one.r.windows });
      expect(four.r.files.map((f) => f.name)).toEqual(["Alpha.txt", "Bravo.txt", "Charlie.txt"]);
      // A question under a heading the part before found still names it as its parent.
      expect(four.rows.find((x) => x[2] === "Alpha question 250.")?.[3]).toBe("ALPHA SECTION 3");
      expect(four.rows.find((x) => x[2] === "Alpha question 130.")?.[3]).toBe("ALPHA SECTION 2");
      // Each file's first read still asks its parts in order, each shown the headings the parts before it found.
      for (const f of four.files) {
        const firsts = four.calls.filter((c) => c.task_id === "AI-TASK-036" && (c.input as { passages: { source_object_id: string } }).passages.source_object_id === f);
        const starts = firsts.map((c) => Number((c.input as { passage_ids: string[] }).passage_ids[0].slice(1)));
        expect(starts.length).toBeGreaterThan(1);
        expect(starts).toEqual([...starts].sort((a, b) => a - b));
        expect(firsts.slice(1).every((c) => c.prompt.user.includes("Headings already in force"))).toBe(true);
      }
    });

    it("stops every call when a write fails, here a read of the rows that lost its lease, and leaves none running", async () => {
      const { db, rfp_id } = setup();
      const files = ["Alpha", "Bravo", "Charlie"].map((n) => addTextFile(db, rfp_id, `${n}.txt`, longFile(n)));
      const at = new Date().toISOString();
      const job = db.insert(jobs).values({ kind: "extraction", rfp_id, correlation_id: "c1", status: "running", started_at: at, heartbeat_at: at, claimed_at: at }).returning().get();
      const stub = createExtractStubGateway();
      let running = 0;
      let asked = 0;
      const gateway: typeof stub = {
        ...stub,
        generate: async (task, input, o) => {
          asked++;
          running++;
          const first = (input as { passages: { source_object_id: string } }).passages.source_object_id === files[0];
          await new Promise((r) => setTimeout(r, first ? 1 : 8));
          running--;
          const out = await stub.generate(task, input, o);
          // The queue gave the rows to another read once the first file's reads were nearly done.
          if (first && task.id === "AI-TASK-037") db.update(jobs).set({ status: "queued" }).where(eq(jobs.job_id, job.job_id)).run();
          return out;
        },
      };
      await expect(holdingRows({ job_id: job.job_id, claimed_at: at }, () => decomposeRequirements(db, gateway, rfp_id, "c1"))).rejects.toBeInstanceOf(RowsLeaseLost);
      expect(running).toBe(0);
      const after = asked;
      await new Promise((r) => setTimeout(r, 40));
      expect(asked).toBe(after);
      expect(rowsOf(db, rfp_id)).toEqual([]);
    });

    it("stops asking once the spend limit refuses a call, and leaves no call running when the read fails", async () => {
      const { db, rfp_id } = setup();
      const files = ["Alpha", "Bravo", "Charlie"].map((n) => addTextFile(db, rfp_id, `${n}.txt`, longFile(n)));
      const stub = createExtractStubGateway();
      let running = 0;
      let asked = 0;
      const gateway: typeof stub = {
        ...stub,
        generate: async (task, input, o) => {
          asked++;
          running++;
          await new Promise((r) => setTimeout(r, 5));
          running--;
          if ((input as { passages: { source_object_id: string } }).passages.source_object_id === files[1]) throw new SpendCeilingError("openai", 10, 10);
          return stub.generate(task, input, o);
        },
      };
      await expect(decomposeRequirements(db, gateway, rfp_id, "c1")).rejects.toBeInstanceOf(SpendCeilingError);
      expect(running).toBe(0);
      const after = asked;
      await new Promise((r) => setTimeout(r, 30));
      expect(asked).toBe(after);
      expect(asked).toBeLessThan(10);
    });
  });

  it("still stops the read when the spend limit refuses a part", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const stub = createExtractStubGateway();
    const gateway: typeof stub = {
      ...stub,
      generate: async () => {
        throw new SpendCeilingError("openai", 10, 10);
      },
    };
    await expect(decomposeRequirements(db, gateway, rfp_id, "c1")).rejects.toBeInstanceOf(SpendCeilingError);
  });

  it("writes the rows the second read could not reach, but counts them read once and the file not done", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({
      outputs: { "AI-TASK-036": scopeClasses, "AI-TASK-037": { status: "cannot_complete_safely", result: null, failure: { reason_code: "other", summary: "x", missing_inputs: [], required_human_action: "x" } } },
    });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r).toMatchObject({ requirements_written: 3, complete: false, files: [{ unaccounted: 0, read_once: 3 }] });
    expect(readsOf(db, rfp_id)[0]).toMatchObject({ complete: false, by_kind: { heading: 1, question: 2, read_once: 3 } });
    expect(readNote(r)).toBe("; 3 rows the second read did not reach; read again to check");
  });

  it("joins a clause the reader cut in two into one row, in the RFP's words", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", "1. Describe your approach to\n\nonboarding new clients.\n");
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": classified([passageClass("P1"), passageClass("P2", { continues: "P1" })]) } });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    const [row] = rowsOf(db, rfp_id);
    expect(r.requirements_written).toBe(1);
    expect([row.source_label, row.requirement_text, row.passage_ids.length]).toEqual(["1", "Describe your approach to onboarding new clients.", 2]);
    expect(readsOf(db, rfp_id)[0].by_kind).toEqual({ question: 1, joined: 1 });
  });

  it("keeps a row the two reads disagree on as a question, marked for a person to confirm", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-036": classified([passageClass("P1", { kind: "heading" }), passageClass("P2", { kind: "instruction" }), passageClass("P3")]),
        "AI-TASK-037": { status: "ok", failure: null, result: { passages: [{ id: "P1", kind: "boilerplate" }, { id: "P2", kind: "question" }, { id: "P3", kind: "boilerplate" }] } },
      },
    });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r.disagreements).toBe(2);
    expect(rowsOf(db, rfp_id).map((x) => [x.kind, x.second_read_kind])).toEqual([
      ["heading", null],
      ["question", "instruction"],
      ["question", "boilerplate"],
    ]);
    // The second read is shown the passages without what the first read said.
    const check = gateway.calls.find((c) => c.task_id === "AI-TASK-037")!;
    // It reads headings too, so a heading that is really a question still reaches a person.
    expect((check.input as { passage_ids: string[] }).passage_ids).toEqual(["P1", "P2", "P3"]);
    expect((check.input as { passages: { text: string } }).passages.text).toContain("[P2; line 3; list item; no. 1] 1. Describe your approach.\n[P3; line 4; list item; no. 2] 2. Name your tooling.");
  });

  it("marks boilerplate that tells the bidder what to do for a person to confirm, and leaves other boilerplate alone", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", "Bidders must submit the signed form by noon.\n\nThe University may cancel this ITN at any time.\n\nThe University shall pay invoices in 30 days.\n");
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { kind: "boilerplate" }), passageClass("P3", { kind: "boilerplate" })]) } });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(rowsOf(db, rfp_id).map((x) => [x.kind, x.second_read_kind])).toEqual([
      ["boilerplate", "instruction"],
      ["boilerplate", null],
      ["boilerplate", null],
    ]);
    // It is not a disagreement between the reads, so the read's own count and note stay as they were.
    expect(r.disagreements).toBe(0);
  });

  it("reads boilerplate that ends on a colon right above a question as a lead-in, and leaves one above anything else as boilerplate", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", "The Contractor shall:\n\nTrack outstanding claims.\n\nThe terms follow:\n\nThe University may cancel this ITN at any time.\n");
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2"), passageClass("P3", { kind: "boilerplate" }), passageClass("P4", { kind: "boilerplate" })]) } });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    // "The Contractor shall:" tells the bidder what to do, but as a lead-in it waits on nobody's confirm.
    expect(rowsOf(db, rfp_id).map((x) => [x.kind, x.second_read_kind])).toEqual([
      ["lead_in", null],
      ["question", null],
      ["boilerplate", null],
      ["boilerplate", null],
    ]);
    expect(r.by_kind).toEqual({ lead_in: 1, question: 1, boilerplate: 2 });
  });

  it("never lets the first read hide a passage as furniture: a question the second read finds becomes a row, the rest are boilerplate", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-036": classified([passageClass("P1", { kind: "furniture" }), passageClass("P2", { kind: "furniture" }), passageClass("P3")]),
        "AI-TASK-037": { status: "ok", failure: null, result: { passages: [{ id: "P1", kind: "boilerplate" }, { id: "P2", kind: "question" }, { id: "P3", kind: "question" }] } },
      },
    });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(rowsOf(db, rfp_id).map((x) => [x.kind, x.second_read_kind, x.requirement_text])).toEqual([
      ["boilerplate", null, "SCOPE"],
      ["question", "furniture", "Describe your approach."],
      ["question", null, "Name your tooling."],
    ]);
    expect(r.disagreements).toBe(1);
    const [read] = readsOf(db, rfp_id);
    expect(read.furniture_ids).toHaveLength(0);
    expect(read.complete).toBe(true);
  });

  it("keeps a cover page the first read calls furniture as rows, and lists only what reads as page furniture (D-347)", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", "State of Minnesota\n\nSWIFT Event # 2000018796\n\nTable of Contents\n\nPage 2 of 15\n\n7\n\n1. Describe your approach.\n");
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-036": classified([1, 2, 3, 4, 5].map((n) => passageClass(`P${n}`, { kind: "furniture" })).concat(passageClass("P6"))),
        "AI-TASK-037": { status: "ok", failure: null, result: { passages: [1, 2, 3, 4, 5].map((n) => ({ id: `P${n}`, kind: "boilerplate" })).concat({ id: "P6", kind: "question" }) } },
      },
    });
    await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(rowsOf(db, rfp_id).map((x) => [x.kind, x.requirement_text])).toEqual([
      ["boilerplate", "State of Minnesota"],
      ["boilerplate", "SWIFT Event # 2000018796"],
      ["question", "Describe your approach."],
    ]);
    const [read] = readsOf(db, rfp_id);
    expect(read.furniture_ids).toHaveLength(3);
    expect(read.complete).toBe(true);
  });

  it("links a row read before passages existed by its words, rather than adding it again", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const old = db
      .insert(requirements)
      .values({ rfp_id, requirement_text: "1. Describe your approach.", normalized_requirement: "describe your approach", category: "experience" })
      .returning()
      .get();
    const r = await decomposeRequirements(db, createExtractStubGateway({ outputs: { "AI-TASK-036": scopeClasses } }), rfp_id, "c1");
    expect(r).toMatchObject({ requirements_written: 2, already_listed: 1, complete: true });
    expect(rowsOf(db, rfp_id).find((x) => x.requirement_id === old.requirement_id)!.passage_ids).toHaveLength(1);
  });

  it("writes each required artifact once, citing the passage that asks for it", async () => {
    const { db, rfp_id } = setup();
    addTextFile(db, rfp_id, "RFP.txt", SCOPE);
    const out = { ...scopeClasses, result: { ...scopeClasses.result, required_artifacts: [{ name: "Signed submission form", passages: ["P2"] }, { name: "Signed submission form", passages: [] }] } };
    const r = await decomposeRequirements(db, createExtractStubGateway({ outputs: { "AI-TASK-036": out } }), rfp_id, "c1");
    expect(r.artifacts_written).toBe(1);
    expect(db.select().from(required_artifacts).all()).toMatchObject([{ name: "Signed submission form", source_reference_ids: [expect.any(String)] }]);
  });

  it("sets answer_slot from the sheet layout for a question row", async () => {
    const { db, rfp_id } = setup();
    const fixture = path.join(tmpDir, "questionnaire.xlsx");
    await makeXlsxFixture(fixture);
    db.insert(package_items)
      .values({
        rfp_id,
        source_type: "portal_download",
        original_filename: "questionnaire.xlsx",
        normalized_display_name: "questionnaire.xlsx",
        captured_by: "tester",
        storage_reference: fixture,
        mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        document_type: "questionnaire",
      })
      .run();
    const gateway = createExtractStubGateway({
      outputs: { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { kind: "instruction" }), passageClass("P3"), passageClass("P4")]) },
    });

    const result = await decomposeRequirements(db, gateway, rfp_id, "c1");

    expect(result.answer_slots_set).toBe(3);
    const row = rowsOf(db, rfp_id)[1];
    expect([row.source_label, row.requirement_text, row.answer_slot, row.kind]).toEqual(["1", "Describe your security program.", { sheet: "Questionnaire", cell: "C2" }, "question"]);
  });

  it("puts the workbook's checksum on the slot, and a read of the file again gives a kept row its cell and checksum (D-451)", async () => {
    const { db, rfp_id } = setup();
    const fixture = path.join(tmpDir, "questionnaire-sum.xlsx");
    await makeXlsxFixture(fixture);
    const item = db
      .insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "questionnaire-sum.xlsx", normalized_display_name: "questionnaire-sum.xlsx", captured_by: "tester", storage_reference: fixture, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire", checksum: "a".repeat(64) })
      .returning()
      .get();
    const outputs = { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { kind: "instruction" }), passageClass("P3"), passageClass("P4")]) };
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c1");
    const row = rowsOf(db, rfp_id)[1];
    expect(row.answer_slot).toEqual({ sheet: "Questionnaire", cell: "C2", checksum: "a".repeat(64) });

    // A slot kept from before checksums, and a file stored again under a new checksum.
    db.update(requirements).set({ answer_slot: { sheet: "Questionnaire", cell: "C2" } }).where(eq(requirements.requirement_id, row.requirement_id)).run();
    db.update(package_items).set({ checksum: "b".repeat(64) }).where(eq(package_items.package_item_id, item.package_item_id)).run();
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c2");
    expect(rowsOf(db, rfp_id).find((x) => x.requirement_id === row.requirement_id)!.answer_slot).toEqual({ sheet: "Questionnaire", cell: "C2", checksum: "b".repeat(64) });
  });

  it("clears the cell of a kept row that a read of the file again finds no cell for (D-451)", async () => {
    const { db, rfp_id } = setup();
    const fixture = path.join(tmpDir, "questionnaire-moved.xlsx");
    await makeXlsxFixture(fixture);
    db.insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "questionnaire-moved.xlsx", normalized_display_name: "questionnaire-moved.xlsx", captured_by: "tester", storage_reference: fixture, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire", checksum: "c".repeat(64) })
      .run();
    const outputs = { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { kind: "instruction" }), passageClass("P3"), passageClass("P4")]) };
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c1");
    const header = rowsOf(db, rfp_id)[0];
    // The header row is no question row, so a read finds no cell for it: a stale cell put on it goes.
    db.update(requirements).set({ answer_slot: { sheet: "Questionnaire", cell: "C1", checksum: "old" } }).where(eq(requirements.requirement_id, header.requirement_id)).run();
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c2");
    const after = rowsOf(db, rfp_id);
    expect(after.find((x) => x.requirement_id === header.requirement_id)!.answer_slot).toBeNull();
    expect(after[1].answer_slot).toEqual({ sheet: "Questionnaire", cell: "C2", checksum: "c".repeat(64) });
  });

  it("gives a kept row with no cell the one a read of the file again finds (D-561)", async () => {
    const { db, rfp_id } = setup();
    const fixture = path.join(tmpDir, "questionnaire-gain.xlsx");
    await makeXlsxFixture(fixture);
    db.insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "questionnaire-gain.xlsx", normalized_display_name: "questionnaire-gain.xlsx", captured_by: "tester", storage_reference: fixture, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire", checksum: "d".repeat(64) })
      .run();
    const outputs = { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { kind: "instruction" }), passageClass("P3"), passageClass("P4")]) };
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c1");
    const row = rowsOf(db, rfp_id)[1];
    // As an older reader left it: the row is listed and may hold a drafted answer, but has no cell in the buyer's file.
    db.update(requirements).set({ answer_slot: null }).where(eq(requirements.requirement_id, row.requirement_id)).run();
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c2");
    expect(rowsOf(db, rfp_id).find((x) => x.requirement_id === row.requirement_id)!.answer_slot).toEqual({ sheet: "Questionnaire", cell: "C2", checksum: "d".repeat(64) });
  });

  it("never gives back a cell a person took off, nor moves one a person chose, on a read of the file again (D-561)", async () => {
    const { db, rfp_id } = setup();
    const fixture = path.join(tmpDir, "questionnaire-off.xlsx");
    await makeXlsxFixture(fixture);
    db.insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "questionnaire-off.xlsx", normalized_display_name: "questionnaire-off.xlsx", captured_by: "tester", storage_reference: fixture, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire", checksum: "e".repeat(64) })
      .run();
    const outputs = { "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { kind: "instruction" }), passageClass("P3"), passageClass("P4")]) };
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c1");
    const row = rowsOf(db, rfp_id)[1];
    const off = editRequirement(db, { rfp_id, requirement_id: row.requirement_id, actor_id: "joana", text: row.requirement_text, label: row.source_label, mandatory_level: row.mandatory_level, kind: row.kind, answer_sheet: "", answer_cell: "" });
    expect(off.ok).toBe(true);
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c2");
    expect(rowsOf(db, rfp_id).find((x) => x.requirement_id === row.requirement_id)!.answer_slot).toBeNull();
    // A cell a person chose stays too, though the read finds another.
    const other = rowsOf(db, rfp_id)[2];
    expect(editRequirement(db, { rfp_id, requirement_id: other.requirement_id, actor_id: "joana", text: other.requirement_text, label: other.source_label, mandatory_level: other.mandatory_level, kind: other.kind, answer_sheet: "Questionnaire", answer_cell: "D9" }).ok).toBe(true);
    await decomposeRequirements(db, createExtractStubGateway({ outputs }), rfp_id, "c3");
    expect(rowsOf(db, rfp_id).find((x) => x.requirement_id === other.requirement_id)!.answer_slot).toEqual({ sheet: "Questionnaire", cell: "D9" });
  });

  it("cuts a file no layout reader takes from its stored page text, and says so", async () => {
    const { db, rfp_id } = setup();
    const id = addItem(db, rfp_id, { name: "Old.pdf", document_type: "solicitation", chunks: [{ locator_value: "page 4", text: "3.2 Service requirements." }] });
    const r = await decomposeRequirements(db, createExtractStubGateway(), rfp_id, "c1");
    expect(r).toMatchObject({ requirements_written: 1, complete: true });
    expect(rowsOf(db, rfp_id).map((x) => [x.source_label, x.requirement_text])).toEqual([["3.2", "Service requirements."]]);
    expect(readsOf(db, rfp_id)[0]).toMatchObject({ package_item_id: id, complete: true, message: expect.stringContaining("cut from its page text") });
  });

  it("reads with the reasoning tier, one setting", () => {
    expect(REQUIREMENT_READ_TIER).toBe("reasoning");
  });
});

describe("parts and checks (pure)", () => {
  const p = (ordinal: number, text = `Passage ${ordinal + 1}.`) => ({ ordinal, text }) as PassageRow;

  it("cuts parts by passage count and size, never splitting a passage", () => {
    const ps = Array.from({ length: 5 }, (_, i) => p(i));
    expect(parts(ps, { maxPassages: 2 }).map((x) => x.map(shortId))).toEqual([["P1", "P2"], ["P3", "P4"], ["P5"]]);
    expect(parts([p(0, "x".repeat(50)), p(1, "y".repeat(50))], { maxChars: 100 })).toHaveLength(2);
    // D-651: a table that fits in one part moves to the next part whole; a longer one is cut.
    const inTable = ps.map((x, i) => (i >= 1 && i <= 3 ? { ...x, style: { table: { n: 1, row: i } } } : x));
    expect(parts(inTable, { maxPassages: 3 }).map((x) => x.map(shortId))).toEqual([["P1"], ["P2", "P3", "P4"], ["P5"]]);
    expect(parts(inTable, { maxPassages: 2 }).map((x) => x.map(shortId))).toEqual([["P1", "P2"], ["P3", "P4"], ["P5"]]);
  });

  it("refuses unknown and repeated ids, and clears a parent or join that points outside the part", () => {
    const { accepted, refused } = checkClasses(
      ["P2", "P3"],
      new Set(["P1"]),
      [passageClass("P2", { parent: "P1" }), passageClass("P3", { parent: "P9", continues: "P4" }), passageClass("P2"), passageClass("P7")],
    );
    expect([...accepted.keys()]).toEqual(["P2", "P3"]);
    expect(accepted.get("P2")!.parent).toBe("P1");
    expect(accepted.get("P3")).toMatchObject({ parent: null, continues: null });
    expect(refused).toBe(4);
  });

  it("refuses a join that would merge what the RFP keeps apart: a numbered item, onto a heading, or across parents", () => {
    const ids = ["P1", "P2", "P3", "P4", "P5", "P6"];
    const { accepted, refused } = checkClasses(
      ids,
      new Set(),
      [
        // Answered out of order: the join is checked once every answer is in.
        passageClass("P3", { parent: "P1", continues: "P2" }),
        passageClass("P1", { kind: "heading" }),
        passageClass("P2", { parent: "P1" }),
        passageClass("P4", { parent: "P1", continues: "P3" }), // carries its own number "2"
        passageClass("P5", { continues: "P1" }), // onto a heading
        passageClass("P6", { parent: "P5", continues: "P4" }), // under a different parent
      ],
      new Map([["P2", "1"], ["P4", "2"]]),
    );
    expect(ids.map((id) => accepted.get(id)!.continues)).toEqual([null, null, "P2", null, null, null]);
    expect(refused).toBe(3);
  });

  it("follows joins back to the passage a row starts at", () => {
    const classes = new Map([
      ["P1", { kind: "question", continues: null }],
      ["P2", { kind: "question", continues: "P1" }],
      ["P3", { kind: "question", continues: "P2" }],
      ["P4", { kind: "furniture", continues: null }],
      ["P5", { kind: "question", continues: "P4" }],
    ] as const);
    expect(Object.fromEntries(rowStarts(["P1", "P2", "P3", "P4", "P5"], new Map(classes)))).toEqual({ P1: "P1", P2: "P1", P3: "P1", P4: "P4", P5: "P5" });
  });

  it("says the reads disagree only when one calls it a question and the other does not", () => {
    expect(disagree("question", "instruction")).toBe(true);
    expect(disagree("instruction", "question")).toBe(true);
    expect(disagree("instruction", "boilerplate")).toBe(false);
    expect(disagree("question", undefined)).toBe(false);
  });

  it("says how much was read in a sentence", () => {
    expect(readSentence([{ name: "RFP.pdf", passages: 10, accounted: 10, unaccounted: 0 }])).toBe("every passage of RFP.pdf");
    expect(readSentence([{ name: "RFP.pdf", passages: 215, accounted: 212, unaccounted: 3 }])).toBe("212 of 215 passages of RFP.pdf; 3 not read yet");
  });
});

describe("isNoise", () => {
  it("drops headers, footers, page numbers and title rows, and keeps real requirements", () => {
    for (const noise of ["Proprietary and Confidential  13", "Sample Reports  1 | P a g e", "Renewal Date", "Total Assigned…", "A: Response Form  | B: Response Form", "Page 3 of 41"]) {
      expect(isNoise(noise), noise).toBe(true);
    }
    for (const real of ["Describe your approach.", "Is an NDA required?", "The proponent shall carry $5M in liability cover.", "The application/solution/service supports multi-factor authentication (MFA) for all user accounts."]) {
      expect(isNoise(real), real).toBe(false);
    }
  });
});

describe("sameKey and withoutLabel", () => {
  it("treats a label in front as the same requirement, keeps a leading count", () => {
    expect(sameKey("1.01 Describe your company.")).toBe(sameKey("Describe your company"));
    expect(sameKey("4.2) The proponent must carry insurance")).toBe(sameKey("The proponent must carry insurance"));
    expect(sameKey("2. Provide references")).toBe(sameKey("Provide references"));
    expect(sameKey("3 references from municipalities")).not.toBe(sameKey("5 references from municipalities"));
  });

  it("drops the row's own label only when it stands alone", () => {
    expect(withoutLabel("1.01 Describe your company.", "1.01")).toBe("Describe your company.");
    expect(withoutLabel("1.1. Describe QA.", "1.1")).toBe("Describe QA.");
    expect(withoutLabel("1.10 Describe QA.", "1.1")).toBe("1.10 Describe QA.");
    expect(withoutLabel("1.1.2 Describe QA.", "1.1")).toBe("1.1.2 Describe QA.");
    expect(withoutLabel("Describe QA.", "1.1")).toBe("Describe QA.");
    expect(withoutLabel(null, "1.1")).toBe(null);
  });
});

describe("NOISE_MAX_WORDS", () => {
  it("keeps a short undirected line at the limit and drops one just under it", () => {
    expect(NOISE_MAX_WORDS).toBe(8);
    expect(isNoise("one two three four five six seven eight")).toBe(false);
    expect(isNoise("one two three four five six seven")).toBe(true);
  });
});
