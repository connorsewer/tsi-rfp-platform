"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { leaversWithWork, nameSubjectPerson, setAway } from "@/lib/people/directory";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { assignQuestionOwners } from "@/lib/write/owners";

/**
 * D-022. The SME directory's three acts: mark someone away (or back), name an owner or backup
 * for a subject area that has none, and move a leaver's open questions to whoever covers
 * their area now. Routing reads the directory everywhere, so every page refreshes.
 */

export interface DirectoryActionResult {
  ok: boolean;
  message: string;
}

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const refresh = () => revalidatePath("/", "layout");

export async function setPersonAway(formData: FormData): Promise<DirectoryActionResult> {
  const r = setAway(getDb(), { person_id: field(formData, "person_id"), until: field(formData, "until") || null, actor_id: DEMO_ACTOR_ID });
  if (r.ok) refresh();
  return r;
}

export async function nameDirectoryPerson(formData: FormData): Promise<DirectoryActionResult> {
  const role = field(formData, "role");
  if (role !== "primary" && role !== "backup") return { ok: false, message: "Choose owner or backup." };
  const person_id = field(formData, "person_id");
  if (!person_id) return { ok: false, message: "Choose a person." };
  const r = nameSubjectPerson(getDb(), {
    domain: field(formData, "domain"),
    subject: field(formData, "subject") || null,
    line_of_business: field(formData, "line_of_business") || null,
    role,
    person_id,
    actor_id: DEMO_ACTOR_ID,
  });
  if (r.ok) refresh();
  return r;
}

/** A leaver's open questions go to whoever covers their area now, one owner change per RFP. */
export async function moveLeaverWork(formData: FormData): Promise<DirectoryActionResult> {
  const db = getDb();
  const person_id = field(formData, "person_id");
  const leaver = leaversWithWork(db).find((l) => l.person_id === person_id);
  if (!leaver) return { ok: false, message: "Nothing of theirs is open any more. Reload to see." };
  if (!leaver.successor) return { ok: false, message: `Nobody covers ${leaver.name}'s area yet. Name an owner or backup first.` };
  const byRfp = new Map<string, string[]>();
  for (const q of leaver.questions) byRfp.set(q.rfp_id, [...(byRfp.get(q.rfp_id) ?? []), q.requirement_id]);
  let moved = 0;
  for (const [rfp_id, requirement_ids] of byRfp) {
    const r = assignQuestionOwners(db, {
      rfp_id,
      scope: { kind: "questions", requirement_ids },
      owner_id: leaver.successor.person_id,
      actor_id: DEMO_ACTOR_ID,
      reason: `${leaver.name} has left; ${leaver.successor.name} covers their area.`,
    });
    if (r.ok) moved += r.changed;
  }
  refresh();
  return { ok: true, message: `Moved ${moved} ${moved === 1 ? "question" : "questions"} from ${leaver.name} to ${leaver.successor.name}.` };
}
