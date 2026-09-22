import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { addPackageItems } from "./store";

function makeRfp(db: ReturnType<typeof openDb>, name: string) {
  return db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer" }).returning().get();
}

describe("store.addPackageItems", () => {
  it("preserves the exact original filename and copies identical bytes", async () => {
    const db = openDb(":memory:");
    const rfp = makeRfp(db, "Filename preservation test");
    const tmp = path.join(os.tmpdir(), `ingest-store-test-${crypto.randomUUID()}.txt`);
    const content = "hello world, this is a fixture file.\n".repeat(50);
    fs.writeFileSync(tmp, content);
    const expectedChecksum = crypto.createHash("sha256").update(content).digest("hex");

    const [row] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ path: tmp, original_filename: "Weird Name (final) v2.txt", source_type: "manual_upload", captured_by: "tester" }],
      { correlation_id: "c1" },
    );

    expect(row.original_filename).toBe("Weird Name (final) v2.txt");
    expect(row.checksum).toBe(expectedChecksum);
    expect(fs.readFileSync(row.storage_reference, "utf8")).toBe(content);

    fs.rmSync(tmp);
    fs.rmSync(path.join("data", "packages", rfp.rfp_id), { recursive: true, force: true });
  });

  it("keeps both rows on a duplicate checksum, and chains supersedes_package_item_id when the filename also matches", async () => {
    const db = openDb(":memory:");
    const rfp = makeRfp(db, "Supersede test");
    const tmp = path.join(os.tmpdir(), `ingest-store-dup-${crypto.randomUUID()}.txt`);
    fs.writeFileSync(tmp, "same content, uploaded twice\n");

    const [first] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ path: tmp, original_filename: "Addendum 1.txt", source_type: "portal_download", captured_by: "tester" }],
      { correlation_id: "c1" },
    );
    const [second] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ path: tmp, original_filename: "Addendum 1.txt", source_type: "portal_download", captured_by: "tester" }],
      { correlation_id: "c2" },
    );

    expect(second.checksum).toBe(first.checksum);
    expect(second.supersedes_package_item_id).toBe(first.package_item_id);
    expect(first.package_item_id).not.toBe(second.package_item_id); // both rows kept

    fs.rmSync(tmp);
    fs.rmSync(path.join("data", "packages", rfp.rfp_id), { recursive: true, force: true });
  });

  it("keeps both rows on a duplicate checksum without chaining when the filename differs", async () => {
    const db = openDb(":memory:");
    const rfp = makeRfp(db, "Duplicate different name test");
    const tmp = path.join(os.tmpdir(), `ingest-store-dup2-${crypto.randomUUID()}.txt`);
    fs.writeFileSync(tmp, "identical bytes, different filenames\n");

    const [first] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ path: tmp, original_filename: "Attachment A.txt", source_type: "portal_download", captured_by: "tester" }],
      { correlation_id: "c1" },
    );
    const [second] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ path: tmp, original_filename: "Attachment A (copy).txt", source_type: "portal_download", captured_by: "tester" }],
      { correlation_id: "c2" },
    );

    expect(second.checksum).toBe(first.checksum);
    expect(second.supersedes_package_item_id).toBeNull();

    fs.rmSync(tmp);
    fs.rmSync(path.join("data", "packages", rfp.rfp_id), { recursive: true, force: true });
  });
});
