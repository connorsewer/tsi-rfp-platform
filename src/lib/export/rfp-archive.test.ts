import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { keepPrompt } from "@/lib/ai-gateway/prompts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { rfpArchive } from "./rfp-archive";

async function read(stream: ReadableStream<Uint8Array>): Promise<JSZip> {
  return JSZip.loadAsync(Buffer.from(await new Response(stream).arrayBuffer()));
}

describe("an RFP's archive", () => {
  it("holds its files, every row that names it, and what its AI runs wrote, but no prompts", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County Collections", issuer_name: "Harbor County" }).returning().get();
    const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Bay City", issuer_name: "Bay City" }).returning().get();
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your approach.", normalized_requirement: "approach", category: "operations" }).run();
    db.insert(S.requirements).values({ rfp_id: other.rfp_id, requirement_text: "Not this one.", normalized_requirement: "x", category: "operations" }).run();
    keepPrompt(db, { prompt_hash: "a".repeat(64), task_id: "AI-TASK-001", task_version: "1", system: "Secret instructions", user: "Draft it" });
    db.insert(S.ai_runs)
      .values({ rfp_id: rfp.rfp_id, correlation_id: "c", task_id: "AI-TASK-001", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "a".repeat(64), schema_version: "1", status: "ok", cost_usd: 0.02, output: { text: "We call first." } })
      .run();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-archive-"));
    fs.mkdirSync(path.join(dir, "packages", rfp.rfp_id, "orig"), { recursive: true });
    fs.writeFileSync(path.join(dir, "packages", rfp.rfp_id, "orig", "RFP.pdf"), "pdf bytes");
    fs.mkdirSync(path.join(dir, "exports", rfp.rfp_id), { recursive: true });
    fs.writeFileSync(path.join(dir, "exports", rfp.rfp_id, "Response.docx"), "docx bytes");
    fs.mkdirSync(path.join(dir, "packages", other.rfp_id), { recursive: true });
    fs.writeFileSync(path.join(dir, "packages", other.rfp_id, "Other.pdf"), "other");

    const archive = rfpArchive(db, rfp.rfp_id, new Date("2026-10-09T15:00:00Z"), dir)!;
    expect(archive.file_name).toBe("harbor-county-collections-archive-2026-10-09.zip");
    expect(archive.counts).toEqual({ files: 2, rows: 3, ai_outputs: 1 });
    const zip = await read(archive.stream);
    expect(Object.keys(zip.files).filter((n) => !n.endsWith("/")).sort()).toEqual(["README.txt", expect.stringMatching(/^ai-output\/.+\.json$/), "exports/Response.docx", "packages/orig/RFP.pdf", "rfp.json"].sort());
    expect(await zip.file("packages/orig/RFP.pdf")!.async("string")).toBe("pdf bytes");

    const doc = JSON.parse(await zip.file("rfp.json")!.async("string"));
    expect(doc.rfp).toMatchObject({ rfp_id: rfp.rfp_id, rfp_name: "Harbor County Collections" });
    expect(doc.tables.requirements.map((r: { requirement_text: string }) => r.requirement_text)).toEqual(["Describe your approach."]);
    expect(doc.tables.ai_runs[0]).not.toHaveProperty("output");
    expect(doc.tables.ai_runs[0]).toMatchObject({ cost_usd: 0.02 });
    const out = JSON.parse(await zip.file(/^ai-output\//)[0].async("string"));
    expect(out.output).toEqual({ text: "We call first." });

    const everything = (await Promise.all(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.async("string")))).join("\n");
    expect(everything).not.toContain("Secret instructions");
    expect(everything).not.toContain("Not this one.");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("holds the RFP's exhibits, every version's row and file (D-222)", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor County" }).returning().get();
    db.insert(S.rfp_exhibits).values({ exhibit_id: "x1", rfp_id: rfp.rfp_id, version_id: "v1", added_by: "nikki", added_at: "2026-10-09T15:00:00Z" }).run();
    db.insert(S.exhibit_versions)
      .values({ version_id: "v1", exhibit_id: "x1", n: 1, name: "COI.pdf", ext: "pdf", mime: "application/pdf", size_bytes: 3, sha256: "a".repeat(64), stored_path: "exhibits/x/v1.pdf", how: "upload", added_by: "nikki", added_at: "2026-10-09T15:00:00Z" })
      .run();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-archive-"));
    fs.mkdirSync(path.join(dir, "exhibits", rfp.rfp_id, "x1"), { recursive: true });
    fs.writeFileSync(path.join(dir, "exhibits", rfp.rfp_id, "x1", "v1.pdf"), "coi");
    const zip = await read(rfpArchive(db, rfp.rfp_id, new Date("2026-10-09T15:00:00Z"), dir)!.stream);
    expect(await zip.file("exhibits/x1/v1.pdf")!.async("string")).toBe("coi");
    const doc = JSON.parse(await zip.file("rfp.json")!.async("string"));
    expect(doc.tables.rfp_exhibits).toHaveLength(1);
    expect(doc.tables.exhibit_versions.map((v: { name: string }) => v.name)).toEqual(["COI.pdf"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is null for an RFP that isn't there", () => {
    expect(rfpArchive(openDb(":memory:"), "nope")).toBeNull();
  });
});
