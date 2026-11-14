import { notFound } from "next/navigation";
import { CrumbName } from "@/components/shell/crumb-name";
import { DepartmentPage, type DepartmentItemRow } from "@/components/people/department-page";
import { PageFrame } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { GROUP_TOPICS, EXPERT_GROUPS, type ExpertGroup } from "@/lib/extract/expert-groups";
import { senderName } from "@/lib/review/reminder-actions";
import { DUE_NOTE, openItems, reminderText, replyWords } from "@/lib/people/department-asks";
import { activeDepartments, departmentRow, departmentsView, onlyFor } from "@/lib/people/departments";
import { shownMe } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { TSI_ZONE, dayInZone } from "@/lib/time/zone";
import { changeDepartmentItemDue, copyDepartmentReminder, moveDepartmentItem, takeBackDepartmentItem } from "../actions";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps<"/people/departments/[department_id]">) {
  const { department_id } = await params;
  const d = departmentRow(getDb(), department_id);
  return { title: `${d && !d.archived_at ? d.name : "Department"} · Signet` };
}

/**
 * D-409. A department's page inside Signet: what is with it now (each open item, who sent it, its reply-by date) and who
 * is in it. Writers and super admins (Nikki's team, the go-between) move, re-date or take back an item and copy a
 * reminder they send themselves; a viewer reads the page and sees no acts. Nothing here is the department's answer.
 */
export default async function DepartmentView({ params }: PageProps<"/people/departments/[department_id]">) {
  await showViewerTimes();
  const { department_id } = await params;
  const db = getDb();
  const d = departmentRow(db, department_id);
  if (!d || d.archived_at) notFound();
  const me = await shownMe();
  const edit = me.role !== "viewer";
  const members = departmentsView(db).find((x) => x.department_id === d.department_id)?.members ?? [];
  const items = openItems(db, { viewer: me.actorId, department_id: d.department_id });
  const rows: DepartmentItemRow[] = items.map((it) => ({
    department_ask_id: it.department_ask_id,
    rfp_name: it.rfp_short,
    label: it.label,
    text: it.text,
    href: `/rfps/${it.rfp_id}/requirements?req=${encodeURIComponent(it.requirement_id)}`,
    due: replyWords(it),
    due_day: it.due_at ? dayInZone(new Date(it.due_at), TSI_ZONE) : null,
    late: it.late,
    sent_by: it.sent_by_name,
  }));
  const topics = d.key && (EXPERT_GROUPS as readonly string[]).includes(d.key) ? GROUP_TOPICS[d.key as ExpertGroup] : null;
  return (
    <PageFrame width="reading">
      <CrumbName name={d.name} />
      <DepartmentPage
        department={{ department_id: d.department_id, name: d.name, topics }}
        items={rows}
        members={members.map((m) => ({ person_id: m.person_id, name: m.name, title: m.title, only: m.only_for_lob ? onlyFor(m.only_for_lob) : null }))}
        others={edit ? activeDepartments(db).filter((x) => x.department_id !== d.department_id).map((x) => ({ value: x.department_id, label: x.name })) : []}
        reminder={edit && items.length ? reminderText(d.name, items, senderName(db, { actor_id: me.actorId, person_id: me.personId })) : null}
        dueNote={rows.some((r) => r.due) ? DUE_NOTE : null}
        edit={edit}
        actorName={me.name}
        acts={edit ? { move: moveDepartmentItem, due: changeDepartmentItemDue, takeBack: takeBackDepartmentItem, copy: copyDepartmentReminder } : null}
      />
    </PageFrame>
  );
}
