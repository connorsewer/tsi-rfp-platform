import { eq } from "drizzle-orm";
import { z } from "zod";
import { policy } from "@/config/policy";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { department_asks, departments } from "@/lib/domain/schema";
import { dueInput, dueRefusal, dueSentence, dueWords, sendDueAt } from "@/lib/review/due-choice";
import { settleRfp } from "@/lib/review/gate-verdicts";
import { senderName } from "@/lib/review/reminder-actions";
import { departmentRow } from "./departments";
import {
  changeAskDue,
  dueProblem,
  moveAsk,
  moveProblem,
  openItems,
  planDepartmentSend,
  recordReminderCopy,
  reminderText,
  sendToDepartment,
  skippedWords,
  takeBackAsk,
  takeBackProblem,
  type OpenItem,
} from "./department-asks";

/**
 * D-409. Sending gates to a department, defined once: the Requirements dialog and the department page serve them through
 * `serverAction`, and Ask runs the same definitions, each on a card a person presses. Ask names only the department the
 * person named or the one a gate's category suggests (`suggested_only` off the page), and asks for a reply-by date
 * rather than picking one; the card states the date either way. A department item is never the department's answer.
 */
type Preview = ActionPreview | ActionRefusal;
type Said = { ok: boolean; message: string };

const nope = (message: string) => refuse("invalid_input", message);
const rfp_id = z.string().min(1).describe("The RFP's id.");
const department_ask_id = z.string().min(1).describe("The department item's id, from the department's open items on People.");
const department_id = z.string().min(1).describe("The department's id, from People's departments.");
const settle = (db: Db, id: string, actor: string) => settleRfp(db, id, actor);
const itemsVersion = (db: Db, ask_id: string) => {
  const r = db.select().from(department_asks).where(eq(department_asks.department_ask_id, ask_id)).get();
  return { [`department_asks:${ask_id}`]: digest(r?.state ?? "", r?.department_id ?? "", r?.due_at ?? "") };
};
/** What an item is, in a sentence: "Minnesota, gate 12". */
const itemWords = (db: Db, ask_id: string): string => {
  const it = openItems(db, { viewer: null }).find((x) => x.department_ask_id === ask_id);
  return it ? `${it.rfp_name}, gate ${it.label}` : "the item";
};
const deptName = (db: Db, ask_id: string) => {
  const r = db.select({ name: departments.name }).from(department_asks).innerJoin(departments, eq(departments.department_id, department_asks.department_id)).where(eq(department_asks.department_ask_id, ask_id)).get();
  return r?.name ?? "the department";
};

/** The open items a person's reminder for a department covers: every open item with it, as the page and Today show them. */
export function reminderItems(db: Db, principal: Pick<Principal, "actor_id" | "person_id">, department_id: string): OpenItem[] {
  return openItems(db, { viewer: principal.actor_id, department_id });
}

/** Who the copy rests: the person themselves, by the id Today knows them by. */
const restsFor = (principal: Pick<Principal, "actor_id" | "person_id">) => principal.person_id ?? principal.actor_id;

export const DEPARTMENT_ASK_ACTIONS = {
  department_send: defineAction({
    name: "department_send",
    title: "Send gates to a department",
    describe: "Sends open gates to one department as a whole, such as Finance, each as its own item with a reply-by date, so the gate waits for that department.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "department_ask_take_back" },
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1, { error: "Choose at least one gate." }).max(200).describe("The gates' requirement ids, from the RFP's requirements page."),
      department_id: z.string({ error: "Choose a department." }).min(1, { error: "Choose a department." }).describe("The department the person named, from People's departments. Never chosen for them."),
      due: dueInput,
    }),
    preview: (i, { db, principal }): Preview => {
      const plan = planDepartmentSend(db, { ...i, suggested_only: principal.via !== "button" });
      if (!plan.ok) return nope(plan.message);
      const left = skippedWords(plan.skipped, plan.department.name);
      if (!plan.items.length) return nope(left.join(" ") || "Nothing to send.");
      const refused = i.due ? dueRefusal(i.due) : null;
      if (refused) return nope(refused);
      const n = plan.items.length;
      return {
        says: `Send ${n === 1 ? `gate ${plan.items[0].label}` : `${n} gates`} to ${plan.department.name}. ${dueSentence(sendDueAt(i.due, policy.sme.default_question_due_days.value)).replace("Due by", "Reply by")}${left.length ? ` ${left.join(" ")}` : ""}`,
        shows: { gates: plan.items.map((x) => x.label), department: plan.department.name },
        versions: Object.fromEntries(plan.items.map((x) => [`department_send:${plan.department.department_id}:${x.requirement_id}`, "new"])),
      };
    },
    lasting: "The gates wait for the department until it answers, or someone moves or takes them back.",
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/people", "/today"],
    run: (i, { db, principal }): Said & { send_id?: string | null; department_id?: string } => {
      const r = sendToDepartment(db, { ...i, actor_id: principal.actor_id, suggested_only: principal.via !== "button" }, settle);
      return r.ok ? { ok: true, message: r.message, send_id: r.send_id, department_id: i.department_id } : r;
    },
  }),

  department_ask_move: defineAction({
    name: "department_ask_move",
    title: "Move a gate to another department",
    describe: "Moves one department item to another department, keeping who sent it and its reply-by date.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ department_ask_id, to_department_id: z.string().min(1, { error: "Choose a department." }).describe("The department to move it to, as the person named it.") }),
    preview: (i, { db, principal }): Preview => {
      const bad = moveProblem(db, { ...i, actor_id: principal.actor_id });
      if (bad) return nope(bad);
      return { says: `Move ${itemWords(db, i.department_ask_id)} from ${deptName(db, i.department_ask_id)} to ${departmentRow(db, i.to_department_id)!.name}`, versions: itemsVersion(db, i.department_ask_id) };
    },
    lasting: "The other department has it from now on, and the record keeps the move.",
    refresh: () => ["/rfps", "/people", "/today"],
    run: (i, { db, principal }): Said => moveAsk(db, { ...i, actor_id: principal.actor_id }, settle),
  }),

  department_ask_due: defineAction({
    name: "department_ask_due",
    title: "Change a department item's reply-by date",
    describe: "Changes the day one department item should be answered by.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ department_ask_id, due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Choose a reply-by date." }).describe("The new reply-by day, as YYYY-MM-DD in TSI time, as the person said it: today or later.") }),
    preview: (i, { db, principal }): Preview => {
      const bad = dueProblem(db, { ...i, actor_id: principal.actor_id });
      if (bad) return nope(bad);
      return { says: `Change the reply-by date for ${itemWords(db, i.department_ask_id)} to ${dueWords(sendDueAt(i.due, 0))}`, versions: itemsVersion(db, i.department_ask_id) };
    },
    lasting: "The department page, the gate and Today use the new date.",
    refresh: () => ["/rfps", "/people", "/today"],
    run: (i, { db, principal }): Said => changeAskDue(db, { ...i, actor_id: principal.actor_id }),
  }),

  department_ask_take_back: defineAction({
    name: "department_ask_take_back",
    title: "Take a gate back from a department",
    describe: "Takes one department item back, so the gate no longer waits for that department.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ department_ask_id }),
    preview: (i, { db, principal }): Preview => {
      const bad = takeBackProblem(db, i.department_ask_id, principal.actor_id);
      if (bad) return nope(bad);
      return { says: `Take ${itemWords(db, i.department_ask_id)} back from ${deptName(db, i.department_ask_id)}`, versions: itemsVersion(db, i.department_ask_id) };
    },
    lasting: "The gate no longer waits for the department, and the record keeps that it was sent.",
    refresh: () => ["/rfps", "/people", "/today"],
    run: (i, { db, principal }): Said => takeBackAsk(db, { ...i, actor_id: principal.actor_id }, settle),
  }),

  department_reminder_copy: defineAction({
    name: "department_reminder_copy",
    title: "Copy a reminder for a department",
    describe: "Shows a ready reminder listing a department's open items and their reply-by dates, and records the copy; nothing is sent.",
    lasting: "The app keeps a record that you copied it, and nothing was sent.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { outside: "The reminder is copied out of Signet, and the record only notes it." },
    input: z.object({ department_id }),
    preview: (i, { db, principal }): Preview => {
      const d = departmentRow(db, i.department_id);
      if (!d || d.archived_at) return nope("That department is not on People any more.");
      const items = reminderItems(db, principal, i.department_id);
      if (!items.length) return nope(`${d.name} has no open items, so there is no reminder to copy.`);
      return {
        says: `Copy this reminder for ${d.name}, about ${items.length === 1 ? "1 item" : `${items.length} items`}. Nothing is sent. You send it yourself.\n\n${reminderText(d.name, items, senderName(db, principal))}`,
        shows: { department: d.name, items: items.map((x) => `${x.rfp_name}, ${x.label}`) },
        versions: { [`department_reminder:${d.department_id}`]: digest(items.map((x) => x.department_ask_id).join(",")) },
      };
    },
    refresh: () => ["/people", "/today"],
    run: (i, { db, principal }): Said & { text?: string } => {
      const d = departmentRow(db, i.department_id);
      const items = reminderItems(db, principal, i.department_id);
      if (!d || !items.length) return { ok: false, message: "There are no open items to remind about." };
      recordReminderCopy(db, { department_id: d.department_id, actor_id: principal.actor_id, remind: restsFor(principal), items: items.length });
      return { ok: true, message: `You copied the reminder for ${d.name}. Nothing was sent. Paste it into your own email or Teams message.`, text: reminderText(d.name, items, senderName(db, principal)) };
    },
  }),
};
