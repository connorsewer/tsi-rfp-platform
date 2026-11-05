import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { addFileOnLink, fileScope, gateFileScope } from "@/lib/review/expert-file-link";
import { addDocumentFile, documentFileScope, keptRefusal } from "@/lib/review/expert-document-files";
import { EXPERT_FILE_MAX_BYTES, refusalWords } from "@/lib/review/expert-files";
import { linkLocked } from "@/lib/review/link-guard";
import { REQUEST_LIMITS } from "@/lib/shell/request-guard";

export const dynamic = "force-dynamic";

/**
 * D-337. The expert sends a file on their link. The token is the credential, and `?rfp=` picks the
 * RFP card on a person's page. The link must be live, hold an open question and its RFP not be moot
 * before the body is read at all; then one file, checked, kept under a generated name, and read in
 * the background (D-399: a section's file is only kept). Answers JSON for the page's own script.
 */
export async function POST(request: Request, ctx: RouteContext<"/r/[token]/upload">) {
  const { token } = await ctx.params;
  const url = new URL(request.url);
  const rfp = url.searchParams.get("rfp");
  // D-337b1: `?for=gate` is a supporting file sent with a gate verdict, kept and never read.
  const gate = url.searchParams.get("for") === "gate";
  const db = getDb();
  // D-341: a browser signed in as someone other than the link's person sends no file through it.
  const locked = await linkLocked(db, token);
  if (locked) return json({ ok: false, message: locked.text }, 403);
  // D-399: `?doc=` is a file kept with a section sent "only confirm", never read.
  const doc = url.searchParams.get("doc");
  if (doc) {
    const held = documentFileScope(db, token, doc);
    if ("ok" in held) return json(held, 404);
  } else {
    const scope = gate ? gateFileScope(db, token) : fileScope(db, token, rfp);
    if ("ok" in scope || !scope.questions.length) return json({ ok: false, message: "This link cannot take a file now. Ask the person who sent it." }, 404);
  }
  const length = Number(request.headers.get("content-length") ?? "");
  // A chunked body has no length; refuse it rather than buffer an uncapped body on a public link.
  // D-399: a section's file is only kept, so its refusals never say Signet reads it.
  const refuse = (code: "too_large" | "bad_file") => (doc ? keptRefusal(code, "TSI") : refusalWords(code, "TSI"));
  if (!(length > 0) || length > REQUEST_LIMITS.reviewUploadBytes) return json({ ok: false, message: refuse("too_large") }, 413);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, message: refuse("bad_file") }, 400);
  }
  const files = [...form.values()].filter((v): v is File => typeof v !== "string");
  const file = form.get("file");
  if (files.length !== 1 || !(file instanceof File) || !file.size) return json({ ok: false, message: "Choose one file." }, 400);
  if (file.size > EXPERT_FILE_MAX_BYTES) return json({ ok: false, message: refuse("too_large") }, 413);
  if (doc) {
    const kept = addDocumentFile(db, { expert_document_id: doc, token, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()) });
    if (!kept.ok) return json(kept, 400);
    return json({ ok: true, message: "Saved. Signet keeps it for TSI and does not read it.", id: kept.row.expert_file_read_id }, 200);
  }
  const r = addFileOnLink(db, gateway, { token, rfp_id: rfp, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), gate });
  if (!r.ok) return json(r, 400);
  return json({ ok: true, message: gate ? "Saved, not read by Signet." : "Signet is reading your file.", id: r.row.expert_file_read_id }, 200);
}

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
