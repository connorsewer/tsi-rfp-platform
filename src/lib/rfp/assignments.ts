import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";

export interface PersonLoad {
  person_id: string;
  /** Questions this person writes. */
  questions: number;
  /** Of those, how many have an approved or final latest version. */
  approved: number;
  /** expert questions sent to them and not answered yet. */
  asked: number;
  /** The earliest due date among their open expert questions. */
  nextDue: string | null;
}

/**
 * Flow review Phase 2 (FX-03): who owns what on one RFP, in one read. Question owners
 * (requirements.proposed_domain_owner_id) and the experts with open expert questions, one row a person.
 */
export function rfpAssignments(db: Db, rfp_id: string): { people: PersonLoad[]; unowned: number; questions: number } {
  const owned = db.all<{ person_id: string | null; questions: number; approved: number }>(sql`
    select r.proposed_domain_owner_id as person_id, count(*) as questions,
      sum(case when (select status from response_items x where x.requirement_id = r.requirement_id order by version desc limit 1) in ('approved', 'final') then 1 else 0 end) as approved
    from requirements r where r.rfp_id = ${rfp_id} and r.kind = 'question'
    group by r.proposed_domain_owner_id`);
  const asked = db.all<{ person_id: string; asked: number; next_due: string | null }>(sql`
    select sme_person_id as person_id, count(*) as asked, min(due_at) as next_due from sme_questions
    where rfp_id = ${rfp_id} and sme_person_id is not null and status not in ('answered', 'withdrawn', 'draft')
    group by sme_person_id`);
  const rows = new Map<string, PersonLoad>();
  const row = (id: string) => rows.get(id) ?? rows.set(id, { person_id: id, questions: 0, approved: 0, asked: 0, nextDue: null }).get(id)!;
  for (const o of owned) {
    if (!o.person_id) continue;
    Object.assign(row(o.person_id), { questions: Number(o.questions), approved: Number(o.approved ?? 0) });
  }
  for (const a of asked) Object.assign(row(a.person_id), { asked: Number(a.asked), nextDue: a.next_due });
  const questions = owned.reduce((n, o) => n + Number(o.questions), 0);
  const unowned = Number(owned.find((o) => !o.person_id)?.questions ?? 0);
  return { people: [...rows.values()].sort((a, b) => b.questions + b.asked - (a.questions + a.asked)), unowned, questions };
}
