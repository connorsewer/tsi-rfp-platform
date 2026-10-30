import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { expert_file_reads } from "@/lib/domain/schema";
import { hiddenRfp } from "@/lib/shell/missing";
import { reader } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * D-337: a file an expert sent, for anyone who reads the RFP. It came from outside TSI, so it is
 * never served as its own type: it always downloads, as bytes, under the name it was sent with.
 * The file must sit under the RFP's own expert-files folder.
 */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/expert-files/[expert_file_read_id]">) {
  const gate = await reader();
  if (!gate.ok) return text(gate.message, 401);
  const { rfp_id, expert_file_read_id } = await ctx.params;
  const db = getDb();
  const row = hiddenRfp(db, rfp_id, gate.me.actorId)
    ? undefined
    : db.select().from(expert_file_reads).where(and(eq(expert_file_reads.expert_file_read_id, expert_file_read_id), eq(expert_file_reads.rfp_id, rfp_id))).get();
  if (!row) return text("That file is not one an expert sent on this RFP.", 404);
  let bytes: Buffer | null = null;
  try {
    const file = fs.realpathSync(path.resolve(row.file_path));
    if (file.startsWith(fs.realpathSync(path.resolve("data", "uploads", rfp_id, "expert-files")) + path.sep)) bytes = fs.readFileSync(file);
  } catch {
    bytes = null;
  }
  if (!bytes) return text("That file is missing.", 404);
  const ascii = row.file_name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
