import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { figureNamer } from "@/lib/exhibits/read";
import { exhibitFileProblem } from "@/lib/exhibits/store";
import { ensureFts, indexContentItem, rawClient } from "@/lib/retrieve/fts";
import { picturesOnVolume, planBackfill, runBackfill } from "./backfill";
import { displayBytes, DISPLAY_MAX_PX, makeDisplayCopy } from "./display";
import { queuePictureRead } from "./picture-job";
import { readPicture } from "./picture-read";
import { imagesAsWords, readOf } from "./reads";

// D-234: display copies, the AI's one read of each picture, and the backfill of the pictures already there.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "media-"));
const display = path.join(dir, "display");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** A PNG of the given size, one colour, with a text chunk standing in for a camera's metadata. */
const png = (width: number, height: number, r = 200) =>
  sharp({ create: { width, height, channels: 3, background: { r, g: 30, b: 30 } } })
    .png()
    .withMetadata({ exif: { IFD0: { Copyright: "Camera owner" } } })
    .toBuffer();

/** A stand-in for the gateway: answers with `answer`, counting its calls. */
function reader(answer: () => unknown) {
  const calls: unknown[] = [];
  const gateway: Pick<AiGateway, "generate"> = {
    generate: (async (_task: unknown, input: unknown) => {
      calls.push(input);
      const output = answer();
      if (output instanceof Error) throw output;
      const ai_run_id = `run-${calls.length}`;
      return { ai_run_id, output, provenance: {} as never, usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0.001, latency_ms: 1 } };
    }) as AiGateway["generate"],
  };
  return { gateway, calls };
}
const ok = (description: string, words = "") => ({ status: "ok", result: { description, words }, failure: null });

describe("a picture's display copy", () => {
  it("is at most 2,000 pixels on its longer side, WebP, without the camera's metadata, and made once", async () => {
    const big = await png(3000, 1200);
    const out = await makeDisplayCopy(big, sha(big), "image/png", display);
    const meta = await sharp(out!).metadata();
    expect(meta).toMatchObject({ format: "webp", width: DISPLAY_MAX_PX, height: 800 });
    expect(meta.exif).toBeUndefined();
    const at = fs.statSync(path.join(display, `${sha(big)}.webp`)).mtimeMs;
    await makeDisplayCopy(big, sha(big), "image/png", display);
    expect(fs.statSync(path.join(display, `${sha(big)}.webp`)).mtimeMs).toBe(at);
  });

  it("keeps a small picture's size, and isn't made for a file that isn't a PNG or JPEG", async () => {
    const small = await png(300, 200, 10);
    expect(await sharp((await makeDisplayCopy(small, sha(small), "image/png", display))!).metadata()).toMatchObject({ width: 300, height: 200 });
    const emf = Buffer.from("not a picture");
    expect(await makeDisplayCopy(emf, sha(emf), "image/emf", display)).toBeNull();
    expect(await makeDisplayCopy(emf, sha(emf), "image/png", display)).toBeNull();
    expect(displayBytes(sha(emf), display)).toBeNull();
  });
});

describe("an exhibit picture's size", () => {
  it("is refused over 25 MB, while other exhibits keep the 50 MB limit", () => {
    expect(exhibitFileProblem("Photo.jpg", 26 * 1024 * 1024)).toMatch(/A picture can be up to 25 MB\. Save a smaller copy and add that\./);
    expect(exhibitFileProblem("Report.pdf", 26 * 1024 * 1024)).toBeNull();
  });
});

describe("the AI's read of a picture", () => {
  it("is made once per picture: the same bytes again cost nothing", async () => {
    const db = openDb(":memory:");
    const bytes = await png(400, 300, 50);
    const { gateway, calls } = reader(() => ok("An org chart of the Regina team.", "Pat Lee\nCollections manager"));
    const p = { sha256: sha(bytes), bytes, mime: "image/png", name: "Org chart.png", rfp_id: null, displayDir: display };
    expect(await readPicture(db, gateway, p)).toMatchObject({ status: "read", read: { description: "An org chart of the Regina team.", words: "Pat Lee\nCollections manager" } });
    expect(await readPicture(db, gateway, p)).toMatchObject({ status: "already" });
    expect(calls).toHaveLength(1);
    // The model looked at the display copy, not the original.
    expect((calls[0] as { image: { mediaType: string } }).image.mediaType).toBe("image/webp");
  });

  it("keeps a failed read, and leaves no row when a spend limit refused it", async () => {
    const db = openDb(":memory:");
    const a = await png(100, 100, 60);
    const failed = reader(() => ({ status: "cannot_complete_safely", result: null, failure: { reason: "other", summary: "Blank picture.", missing_inputs: [], required_human_action: "" } }));
    expect(await readPicture(db, failed.gateway, { sha256: sha(a), bytes: a, mime: "image/png", name: "a.png", rfp_id: null, displayDir: display })).toMatchObject({ status: "failed" });
    expect(readOf(db, sha(a))).toMatchObject({ status: "failed", message: "Blank picture." });
    const b = await png(100, 100, 70);
    const refused = reader(() => new SpendCeilingError("openai", 1, 1, "person"));
    expect(await readPicture(db, refused.gateway, { sha256: sha(b), bytes: b, mime: "image/png", name: "b.png", rfp_id: null, displayDir: display })).toMatchObject({ status: "failed", read: null });
    expect(readOf(db, sha(b))).toBeNull();
  });

  it("isn't queued unless PICTURE_READ=on", async () => {
    const db = openDb(":memory:");
    vi.stubEnv("PICTURE_READ", undefined);
    expect(queuePictureRead(db, { version_id: "v", mime: "image/png", sha256: "a".repeat(64), name: "Org chart.png" }, "rfp")).toBeNull();
    vi.unstubAllEnvs();
  });
});

/** A library answer with two pictures, files under `dir/library`. */
async function libraryAnswer(db: Db) {
  const lib = path.join(dir, "library");
  fs.mkdirSync(lib, { recursive: true });
  const chart = await png(500, 400, 90);
  const map = await png(600, 400, 120);
  fs.writeFileSync(path.join(lib, `${sha(chart)}.png`), chart);
  fs.writeFileSync(path.join(lib, `${sha(map)}.png`), map);
  const item = db
    .insert(S.content_items)
    .values({
      title: "Who is on the team?",
      content_type: "atomic_answer",
      origin: "responsive_export",
      content_text_or_reference: "Our team:\n[image 1]\nWhere we are:\n[image 2]",
      trust_status: "approved_trusted",
      content_hash: "h",
      metadata: { images: [{ stored: `${sha(chart)}.png`, mime: "image/png" }, { stored: `${sha(map)}.png`, mime: "image/png" }] },
    } as typeof S.content_items.$inferInsert)
    .returning()
    .get();
  return { item, chart, map, lib };
}

describe("the backfill of the pictures already there", () => {
  it("counts first, then makes copies and reads each picture once, and search finds an answer by a word in its picture", async () => {
    const db = openDb(":memory:");
    const { item, chart, map, lib } = await libraryAnswer(db);
    ensureFts(db);
    indexContentItem(db, { content_item_id: item.content_item_id, title: item.title, body: item.content_text_or_reference, tags: "" });
    const pictures = picturesOnVolume(db, { libraryDir: lib });
    expect(pictures.map((p) => p.sha256).sort()).toEqual([sha(chart), sha(map)].sort());
    expect(planBackfill(db, pictures, { displayDir: path.join(dir, "d2") })).toEqual({ pictures: 2, missing: 0, copies_to_make: 2, to_read: 2 });

    const { gateway, calls } = reader(() => ok(calls.length === 1 ? "An org chart." : "A map of the offices.", calls.length === 1 ? "Ravinder Okafor" : "Regina"));
    // One read at most this run: the cap stops it, and a second run carries on.
    const first = await runBackfill(db, pictures, { gateway, read: true, limit: 1, maxUsd: 5, displayDir: path.join(dir, "d2") });
    expect(first).toMatchObject({ copies: 2, read: 1, stopped: "Stopped at 1 reads." });
    const second = await runBackfill(db, pictures, { gateway, read: true, maxUsd: 5, displayDir: path.join(dir, "d2") });
    expect(second).toMatchObject({ copies: 0, read: 1, stopped: null });
    expect(calls).toHaveLength(2);
    expect(planBackfill(db, pictures, { displayDir: path.join(dir, "d2") })).toMatchObject({ copies_to_make: 0, to_read: 0 });

    const found = rawClient(db).prepare(`SELECT content_item_id FROM content_fts WHERE content_fts MATCH 'okafor'`).all();
    expect(found).toEqual([{ content_item_id: item.content_item_id }]);
    // The library entry itself is unchanged.
    expect(db.select().from(S.content_items).get()!.content_text_or_reference).toBe("Our team:\n[image 1]\nWhere we are:\n[image 2]");
    expect(imagesAsWords(db, item.content_text_or_reference, item.metadata)).toBe("Our team:\n[Graphic: An org chart.]\nWhere we are:\n[Graphic: A map of the offices.]");
  });

  it("without reads, changes no row", async () => {
    const db = openDb(":memory:");
    const { lib } = await libraryAnswer(db);
    const r = await runBackfill(db, picturesOnVolume(db, { libraryDir: lib }), { read: false, maxUsd: 5, displayDir: path.join(dir, "d3") });
    expect(r).toMatchObject({ copies: 2, read: 0 });
    expect(db.select().from(S.picture_reads).all()).toEqual([]);
  });
});

describe("a graphic in an answer, as Ask reads it", () => {
  it("is its name and, once read, what it shows", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const pic = "b".repeat(64);
    db.insert(S.exhibit_versions).values({ version_id: "v1", exhibit_id: "e1", n: 1, name: "Org chart.png", ext: ".png", mime: "image/png", size_bytes: 1, sha256: pic, stored_path: "x", how: "upload", added_by: "joanna.neal" }).run();
    db.insert(S.rfp_exhibits).values({ exhibit_id: "e1", rfp_id, version_id: "v1", added_by: "joanna.neal" } as typeof S.rfp_exhibits.$inferInsert).run();
    expect(figureNamer(db, rfp_id)("e1")).toBe("Org chart.png");
    // A failed read reads as the name alone, never an empty description.
    db.insert(S.picture_reads).values({ sha256: pic, status: "failed", message: "The AI service did not answer." }).run();
    expect(figureNamer(db, rfp_id)("e1")).toBe("Org chart.png");
    db.update(S.picture_reads).set({ status: "read", description: "An org chart [draft]\nof the team.", words: "Pat Lee" }).run();
    expect(figureNamer(db, rfp_id)("e1")).toBe("Org chart.png, An org chart draft of the team.");
  });
});
