import { FILES_PER_MESSAGE } from "@/lib/ask/file-part";
import { formatBytes, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";

/** D-218. Each file goes up on its own to `POST /api/ask/files` as soon as it is picked; Send waits while one is going up. */

export interface ComposerFile {
  key: string;
  name: string;
  size_bytes: number;
  state: "uploading" | "ready" | "not_added";
  file_id?: string;
  /** "PDF", "DOCX", or "File"; set once stored. */
  type?: string;
  message?: string;
}

export interface ShownFile {
  name: string;
  type: string;
  size_bytes: number;
}

export interface Outgoing {
  ids: string[];
  shown: ShownFile[];
}

export const ENDPOINT = "/api/ask/files";

/** The server says the same. */
export function pickProblem(f: { size: number }): string | null {
  if (!f.size) return "That file is empty.";
  if (f.size > UPLOAD_LIMIT_BYTES) return `That file is ${formatBytes(f.size)}. Ask takes files up to ${UPLOAD_LIMIT_MB} MB.`;
  return null;
}

export function takeFiles(held: readonly ComposerFile[], picked: ReadonlyArray<Pick<File, "name" | "size">>, key: () => string): { add: ComposerFile[]; note: string | null } {
  const room = Math.max(0, FILES_PER_MESSAGE - held.filter((f) => f.state !== "not_added").length);
  const add = picked.slice(0, room).map((f): ComposerFile => {
    const problem = pickProblem(f);
    return problem ? { key: key(), name: f.name, size_bytes: f.size, state: "not_added", message: problem } : { key: key(), name: f.name, size_bytes: f.size, state: "uploading" };
  });
  const left = picked.length - add.length;
  return { add, note: left ? `A message carries up to ${FILES_PER_MESSAGE} files, so ${left === 1 ? "1 was not" : `${left} were not`} added. Send these, then attach the rest.` : null };
}

export const uploading = (files: readonly ComposerFile[]) => files.some((f) => f.state === "uploading");

export const filesToSend = (files: readonly ComposerFile[]) => files.flatMap((f) => (f.state === "ready" && f.file_id ? [f.file_id] : []));

export const shownFiles = (files: readonly ComposerFile[]): ShownFile[] => files.flatMap((f) => (f.state === "ready" ? [{ name: f.name, type: f.type ?? "File", size_bytes: f.size_bytes }] : []));

export const fileMeta = (f: Pick<ComposerFile, "state" | "size_bytes">) => (f.state === "uploading" ? "Uploading…" : formatBytes(f.size_bytes));

export const attachedLine = (files: readonly ShownFile[]) => `Attached: ${files.map((f) => `${f.name} (${f.type}, ${formatBytes(f.size_bytes)})`).join(", ")}`;

export async function uploadFile(file: File): Promise<{ ok: true; file_id: string; name: string; type: string; size_bytes: number } | { ok: false; message: string }> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(ENDPOINT, { method: "POST", body: form }).catch(() => null);
  if (!res) return { ok: false, message: "That file could not be sent. Check your connection and attach it again." };
  const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; file?: { file_id: string; name: string; type: string; size_bytes: number } } | null;
  if (res.ok && body?.ok && body.file) return { ok: true, ...body.file };
  // The proxy's own refusals (another site, too large, too many posts) come as plain text.
  return { ok: false, message: body?.message ?? (res.status === 413 ? `Ask takes files up to ${UPLOAD_LIMIT_MB} MB.` : "That file could not be added. Attach it again.") };
}

/** Files, not text or a link. */
export const carriesFiles = (types: ReadonlyArray<string> | DOMStringList | undefined) => !!types && Array.from(types as ArrayLike<string>).includes("Files");
