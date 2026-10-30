import { NextResponse, type NextRequest } from "next/server";
import { refusal } from "@/lib/actions/refusals";
import { getDb } from "@/lib/domain/db";
import { FEEDBACK_KIND } from "@/lib/domain/enums";
import { FEEDBACK_MAX, PICTURE_MAX_BYTES, sendFeedback, type FeedbackKind } from "@/lib/feedback/notes";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const said = (message: string, status: number) => NextResponse.json({ ok: false, message }, { status, headers: NO_STORE });
const FIELDS = new Set(["kind", "body", "path", "page_title", "viewport", "picture"]);

/**
 * D-239. The Send feedback box: a person's note about Signet, with where they were and, when they
 * keep it, a picture of the page or a screenshot of their own. Everyone signed in, viewers too: it is
 * a note to the team about the app, not a change to a record.
 *
 * The proxy has already refused a write from another site and a body past its multipart limit. This
 * takes a form of the fields above only; the picture is one PNG or JPEG of 10 MB or less, and nothing
 * it was sent makes a path.
 */
export async function POST(request: NextRequest) {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return said("Send the feedback as a form.", 415);
  const length = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(length) && length > PICTURE_MAX_BYTES + 64 * 1024) return NextResponse.json(refusal("feedback_picture"), { status: 413, headers: NO_STORE });

  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return said("Send the feedback as a form.", 400);
  }
  if ([...form.keys()].some((k) => !FIELDS.has(k))) return said("Send the note's fields, and nothing else.", 400);
  const text = (k: string, max: number) => {
    const v = form.get(k);
    return typeof v === "string" ? v.slice(0, max) : null;
  };
  const kind = text("kind", 10);
  if (!kind || !(FEEDBACK_KIND as readonly string[]).includes(kind)) return said("Say whether it is a bug or an idea.", 400);
  const file = form.get("picture");
  if (file !== null && typeof file === "string") return said("Send the picture as a file.", 400);
  const picture = file && file.size > 0 ? { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type } : null;

  const sent = await sendFeedback(
    getDb(),
    { actor_id: me.actorId },
    {
      kind: kind as FeedbackKind,
      body: text("body", FEEDBACK_MAX * 2) ?? "",
      path: text("path", 1000),
      page_title: text("page_title", 400),
      viewport: text("viewport", 40),
      picture,
    },
    "button",
  );
  return NextResponse.json(sent, { status: sent.ok ? 200 : 400, headers: NO_STORE });
}

