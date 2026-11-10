import { senderName } from "@/lib/review/reminder-actions";
import { openItems, reminderText } from "@/lib/people/department-asks";
import { activeDepartments, departmentRow, departmentsView, onlyFor } from "@/lib/people/departments";
import { outside } from "@/lib/ask/untrusted";
import { defineView } from "../view";
import { rfpLines } from "./lines";

/**
 * D-409. A department's page: each open item (its id, the gate, its reply-by date, who sent it) and who is in it. A
 * writer also gets the reminder as Copy reminder copies it and the departments an item can move to. Nothing on it is the
 * department's answer.
 */
export const departmentView = defineView({
  route: "/people/departments/[department_id]",
  title: "Department",
  roleShaped: true,
  read: ({ db, params, principal }) => {
    const d = departmentRow(db, params.department_id);
    if (!d || d.archived_at) return null;
    const items = openItems(db, { viewer: principal.actor_id, department_id: d.department_id });
    const writer = principal.role !== "viewer";
    // The gate's words come from the buyer's file: marked as outside text until a person reviewed the row, as on Requirements.
    const lines = new Map([...new Set(items.map((i) => i.rfp_id))].map((id) => [id, rfpLines(db, id)] as const));
    return {
      department_id: d.department_id,
      department: d.name,
      open_items: items.map((it) => ({
        department_ask_id: it.department_ask_id,
        rfp: it.rfp_name,
        gate: it.label,
        text: lines.get(it.rfp_id)!.line(it.requirement_id, it.text),
        reply_by: it.due_at,
        late: it.late,
        sent_by: it.sent_by_name,
        // The send it came in, for gates_file: the same gates as Excel or Word.
        send_id: it.send_id,
        rfp_id: it.rfp_id,
        opens: `/rfps/${it.rfp_id}/requirements?req=${encodeURIComponent(it.requirement_id)}`,
      })),
      members: (departmentsView(db).find((x) => x.department_id === d.department_id)?.members ?? []).map((m) => ({ name: m.name, only: m.only_for_lob ? onlyFor(m.only_for_lob) : null })),
      ...(writer
        ? {
            can_move_to: activeDepartments(db).filter((x) => x.department_id !== d.department_id).map((x) => ({ department_id: x.department_id, name: x.name })),
            // It quotes each gate's words, so it is outside text as a whole.
            reminder: items.length ? outside("buyer_file", reminderText(d.name, items, senderName(db, principal))) : null,
          }
        : {}),
    };
  },
});
