import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { docxResponse } from "@/lib/export/download";
import { wordRefused } from "@/lib/export/takes-word";
import { cleanedIn } from "@/lib/go-no-go/outside";
import { goNoGoVersion, latestGoNoGo, recordGoNoGoExport } from "@/lib/go-no-go/store";
import { goNoGoDocx, goNoGoFileName } from "@/lib/go-no-go/word";
import { summaryWords } from "@/lib/go-no-go/words";
import { writer } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { viewerZone } from "@/lib/shell/viewer-zone";

export const dynamic = "force-dynamic";

/**
 * The go/no-go summary as a Word file: the newest frozen version, or `?v=<sequence>` for one
 * named version. It is drawn from the version's event with planted lines taken out, never from
 * the live records, and each download records `go_no_go.summary_exported` with the version's
 * hash. Only a writer or a super admin takes one (`takes-word.ts`); a viewer prints the page.
 */
export async function GET(request: Request, ctx: RouteContext<"/rfps/[rfp_id]/decision/summary/file">) {
  const gate = await writer();
  if (!gate.ok) return wordRefused(gate);
  const { rfp_id } = await ctx.params;
  const db = getDb();
  const asked = new URL(request.url).searchParams.get("v");
  const sequence = asked && /^\d+$/.test(asked) ? Number(asked) : null;
  if (asked && sequence === null) return new Response("That isn't a summary version.", { status: 400 });
  const version = sequence === null ? latestGoNoGo(db, rfp_id) : goNoGoVersion(db, rfp_id, sequence);
  if (!version) return new Response("No go/no-go summary has been made for this RFP yet.", { status: 404 });

  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const words = summaryWords(cleanedIn(version.summary), { at: version.made_at, by: version.made_by }, (id) => actorName(id, roster), await viewerZone());
  const buffer = await goNoGoDocx(words);
  recordGoNoGoExport(db, { rfp_id, actor_id: gate.me.actorId, version, format: "docx" });
  return docxResponse(buffer, goNoGoFileName(words.title));
}
