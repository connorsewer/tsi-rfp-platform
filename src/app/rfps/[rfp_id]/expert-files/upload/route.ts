import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { EXPERT_FILE_MAX_BYTES, refusalWords } from "@/lib/review/expert-files";
import { addWriterFile } from "@/lib/review/writer-files";
import { hiddenRfp } from "@/lib/shell/missing";
import { writer } from "@/lib/shell/me";
import { REQUEST_LIMITS } from "@/lib/shell/request-guard";

export const dynamic = "force-dynamic";

/**
 * D-337b2. A writer adds a file an expert sent by email, on one open question (`?q=`). Signed in, a
 * writer, and the RFP theirs to see, before the body is read; then the same limits as the expert's
 * upload route (one file, 15 MB, PDF, Word, Excel or text, checked by its bytes). Signet reads it
 * against the expert's open questions, charged to the writer; on a gate question it is kept and
 * never read. Answers JSON for the page's own script.
 */
export async function POST(request: Request, ctx: RouteContext<"/rfps/[rfp_id]/expert-files/upload">) {
  const gate = await writer();
  if (!gate.ok) return json({ ok: false, message: gate.message }, 403);
  const { rfp_id } = await ctx.params;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const db = getDb();
  if (!q || hiddenRfp(db, rfp_id, gate.me.actorId)) return json({ ok: false, message: "That expert question is not on this RFP." }, 404);
  const length = Number(request.headers.get("content-length") ?? "");
  // The expert route's limit: a chunked body has no length, and is refused rather than buffered uncapped.
  if (!(length > 0) || length > REQUEST_LIMITS.reviewUploadBytes) return json({ ok: false, message: tooLarge() }, 413);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, message: refusalWords("bad_file", "TSI").replace(", or write your reply", ", or paste what they said") }, 400);
  }
  const files = [...form.values()].filter((v): v is File => typeof v !== "string");
  const file = form.get("file");
  if (files.length !== 1 || !(file instanceof File) || !file.size) return json({ ok: false, message: "Choose one file." }, 400);
  if (file.size > EXPERT_FILE_MAX_BYTES) return json({ ok: false, message: tooLarge() }, 413);
  const r = addWriterFile(db, gateway, { rfp_id, sme_question_id: q, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), actor_id: gate.me.actorId });
  if (!r.ok) return json(r, 400);
  return json({ ok: true, message: r.gate ? "Saved, not read by Signet." : "Signet is reading the file.", id: r.row.expert_file_read_id }, 200);
}

const tooLarge = () => refusalWords("too_large", "TSI").replace(", or write your reply", ", or paste what they said");
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
