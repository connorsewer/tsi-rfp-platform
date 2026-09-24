import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decodeXmlText } from "./library-doc";
import { LIBRARY_FILE_DIR } from "./documents";

/**
 * D-045. The pictures inside Responsive answers (org charts, screenshots, sample letters). The
 * parser keeps each image's relationship id and writes `[image N]` where it sat; this copies the
 * image out of the Word file to `data/library/<sha256><ext>`, the same store the document shelf
 * uses, so the hosted copy can serve it. Matching bytes share one file.
 */

export interface AnswerImage {
  /** File name under data/library. */
  stored: string;
  mime: string;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".emf": "image/emf",
  ".wmf": "image/wmf",
};

const unzip = (docx: string, entry: string): Buffer | null => {
  const r = spawnSync("unzip", ["-p", docx, entry], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return r.status === 0 && r.stdout.length ? r.stdout : null;
};

/** Relationship id -> zip entry, for one Word file. */
export function imageTargets(docx: string): Map<string, string> {
  const out = new Map<string, string>();
  const rels = unzip(docx, "word/_rels/document.xml.rels")?.toString("utf8") ?? "";
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = /\bId="([^"]*)"/.exec(m[1])?.[1];
    const target = /\bTarget="([^"]*)"/.exec(m[1])?.[1];
    const type = /\bType="([^"]*)"/.exec(m[1])?.[1] ?? "";
    if (!id || !target || !/\/image$/.test(type) || /TargetMode="External"/.test(m[1])) continue;
    const t = decodeXmlText(target);
    out.set(id, t.startsWith("/") ? t.slice(1) : path.posix.normalize(`word/${t}`));
  }
  return out;
}

/** Copies an answer's images out of its Word file. A missing or unreadable one is left out as null. */
export function storeAnswerImages(docx: string, ids: readonly string[], targets: Map<string, string>, storeDir = LIBRARY_FILE_DIR): (AnswerImage | null)[] {
  return ids.map((id) => {
    const entry = targets.get(id);
    if (!entry) return null;
    const ext = path.extname(entry).toLowerCase();
    const mime = MIME[ext];
    if (!mime) return null;
    const bytes = unzip(docx, entry);
    if (!bytes) return null;
    const stored = `${createHash("sha256").update(bytes).digest("hex")}${ext}`;
    const dest = path.join(storeDir, stored);
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(storeDir, { recursive: true });
      fs.writeFileSync(dest, bytes);
    }
    return { stored, mime };
  });
}
