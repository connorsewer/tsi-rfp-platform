import fs from "node:fs/promises";
import type { ExtractedChunk } from "./types";

const MAX = 1500;

/**
 * A plain-text notice or solicitation (end-to-end run, 2026-09-24: a .txt package file was
 * stored with no text). Paragraphs are grouped into chunks of about 1,500 characters; each
 * chunk's locator is the number of its first paragraph.
 */
export async function extractPlainText(file: string): Promise<{ chunks: ExtractedChunk[] }> {
  const raw = (await fs.readFile(file, "utf8")).replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const paragraphs = raw.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: ExtractedChunk[] = [];
  let text = "";
  let first = 1;
  paragraphs.forEach((p, i) => {
    if (text && text.length + p.length + 2 > MAX) {
      chunks.push({ ordinal: chunks.length, locator_type: "paragraph", locator_value: String(first), text, char_count: text.length });
      text = "";
    }
    if (!text) first = i + 1;
    text = text ? `${text}\n\n${p}` : p;
  });
  if (text) chunks.push({ ordinal: chunks.length, locator_type: "paragraph", locator_value: String(first), text, char_count: text.length });
  return { chunks };
}
