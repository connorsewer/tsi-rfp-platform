import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import { REQUEST_LIMITS, sizeRefusal } from "@/lib/shell/request-guard";
import { DOCUMENT_FILE_HELP } from "@/app/r/[token]/document-files";
import { EXPERT_FILE_MAX_BYTES, EXPERT_FILE_MAX_MB, EXPERT_FILES_PER_REPLY } from "./expert-file-limits";
import { refusalWords } from "./expert-files";

describe("one size for a file, everywhere it is checked", () => {
  it("holds the expert file limits the pages and the server read", () => {
    expect(EXPERT_FILE_MAX_MB).toBe(15);
    expect(EXPERT_FILE_MAX_BYTES).toBe(15 * 1024 * 1024);
    expect(EXPERT_FILES_PER_REPLY).toBe(5);
  });

  it("says the same words as before", () => {
    expect(refusalWords("too_large", "Nikki")).toBe("This file is over 15 MB. Send a smaller file, or write your reply.");
    const upload = new Headers({ "content-type": "multipart/form-data; boundary=x", "content-length": String(REQUEST_LIMITS.reviewUploadBytes + 1) });
    expect(sizeRefusal("POST", "/r/abc/upload", upload, { review: true })?.message).toBe(refusalWords("too_large", "Nikki"));
    expect(DOCUMENT_FILE_HELP).toBe("Signet keeps it for TSI and does not read it. Up to 5 files, 15 MB each.");
  });

  it("lets one expert file through the review-link ceiling, with room for the form", () => {
    expect(REQUEST_LIMITS.reviewUploadBytes).toBe(EXPERT_FILE_MAX_BYTES + 1024 * 1024);
  });

  it("sets the upload ceiling from one number in the proxy, the server-action limit and the request guard", () => {
    expect(UPLOAD_LIMIT_MB).toBe(50);
    expect(REQUEST_LIMITS.uploadBytes).toBe(UPLOAD_LIMIT_BYTES);
    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBe(`${UPLOAD_LIMIT_MB}mb`);
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe(`${UPLOAD_LIMIT_MB}mb`);
  });
});
