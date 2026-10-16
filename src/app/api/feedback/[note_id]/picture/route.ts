import { NextResponse } from "next/server";
import { getDb } from "@/lib/domain/db";
import { feedbackPicture } from "@/lib/feedback/notes";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** D-239. A feedback note's picture, for its sender or a super admin; anyone else gets nothing. */
export async function GET(_request: Request, ctx: RouteContext<"/api/feedback/[note_id]/picture">) {
  const me = await currentMe();
  if (!me) return new NextResponse(null, { status: 401 });
  const { note_id } = await ctx.params;
  const bytes = feedbackPicture(getDb(), me.actorId, note_id);
  if (!bytes) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}
