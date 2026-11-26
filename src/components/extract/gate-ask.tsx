"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceList } from "@/components/tsi/choice-list";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { buttonVariants } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ExpertDue, useUsualDueDay } from "@/components/write/expert-due";
import { LinkBox } from "@/components/write/link-box";

/** `again` (D-470): the link the expert already had, handed back to send again; it can be copied again on People. */
export type GateAskPacket = { path: string; expires_at: string; reviewer: string; gates: number; emailed_to: string | null; again?: boolean };
export type GateAskAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; packets?: GateAskPacket[] }>;

/** A picked open gate and the expert its subject area suggests, if anyone is on file (D-302). */
export type AskableGate = {
  id: string;
  name: string;
  expert: { id: string; name: string; area: string } | null;
  /** D-455: the person a person chose on the row ("Who confirms we can comply"). It comes before the suggestion. */
  confirms?: { id: string; name: string } | null;
  /** People it is already out to and still open. */
  out: string[];
  /** D-409: the department its category suggests, by id, when that department is on People. */
  department?: string | null;
};

/** D-409: a department the dialog offers, first, before people. */
export type DepartmentChoice = { id: string; name: string; members: number };
export type DepartmentSendAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; send_id?: string | null; department_id?: string }>;
const SOMEONE = "someone";

/** D-470: the result names what it hands over. A link the expert already had is not "made". */
export function linksTitle(packets: GateAskPacket[]): string {
  const n = packets.length;
  if (packets.every((p) => !p.again)) return n === 1 ? "Link made" : `${n} links made`;
  return n === 1 ? `Link for ${packets[0].reviewer}` : `${n} links to send`;
}

/**
 * One press: a call per person, in order. A person's refusal doesn't stop the rest; gates already out to the person
 * picked are left out before asking. Returns what was said, the new links, and the sentence for what didn't go.
 */
export async function pressGates(rfpId: string, byPerson: Map<string, AskableGate[]>, ask: GateAskAct, nameOf: (id: string) => string, due?: string): Promise<{ said: string[]; packets: GateAskPacket[]; refused: string[] }> {
  const said: string[] = [];
  const packets: GateAskPacket[] = [];
  const refused: string[] = [];
  for (const [person, gs] of byPerson) {
    const already = gs.filter((g) => g.out.includes(person));
    const going = gs.filter((g) => !g.out.includes(person));
    if (already.length) said.push(`${already.length === 1 ? `Gate ${already[0].name} is` : `Gates ${labels(already.map((g) => g.name))} are`} already out to ${nameOf(person)}.`);
    if (!going.length) continue;
    const fd = new FormData();
    fd.set("requirement_ids", going.map((r) => r.id).join(","));
    fd.set("sme_person_id", person);
    if (due) fd.set("due", due);
    const r = await ask(rfpId, fd);
    if (!r.ok) {
      refused.push(`${going.length === 1 ? `Gate ${going[0].name}` : `Gates ${labels(going.map((g) => g.name))}`} did not go to ${nameOf(person)}: ${r.message}`);
      continue;
    }
    said.push(r.message);
    packets.push(...(r.packets ?? []));
  }
  return { said, packets, refused };
}

/** One group in the dialog: its gates and who is pre-picked, if anyone. */
export type GateGroup = { key: string; to: string; chosen: { id: string; name: string } | null; expert: AskableGate["expert"]; gates: AskableGate[] };

/**
 * D-455: the gates grouped by who is pre-picked. A person chosen on the row wins; the subject area's expert only fills a
 * row where nobody was chosen (D-302); gates with neither come last and wait for a pick.
 */
export function groupGates(rows: AskableGate[], onPeople?: ReadonlySet<string>): GateGroup[] {
  const m = new Map<string, GateGroup>();
  for (const row of rows) {
    // Someone taken off People since they were chosen cannot be asked; the suggestion fills the gate instead.
    const r = row.confirms && onPeople && !onPeople.has(row.confirms.id) ? { ...row, confirms: null } : row;
    const key = r.confirms ? `chosen:${r.confirms.id}` : r.expert ? `expert:${r.expert.id}` : "";
    const g = m.get(key) ?? { key, to: r.confirms?.id ?? r.expert?.id ?? "", chosen: r.confirms ?? null, expert: r.confirms ? null : r.expert, gates: [] };
    g.gates.push(row);
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => (a.key === "" ? 1 : b.key === "" ? -1 : 0));
}

/** Someone on People the dialog can name. */
export type AskablePerson = { id: string; name: string; department: string | null };

/** "4.1, 4.2 and 4.5", or the first three and a count. */
function labels(xs: string[]): string {
  if (xs.length > 4) return `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more`;
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/**
 * D-235, D-302: the picked open gates go to the people this dialog names, one link per person for the RFP (D-212).
 * Gates are grouped by who is pre-picked: the person chosen on the row, else the expert their subject area suggests
 * (D-455), with the reason; the person
 * can change who for any group, and a group with nobody suggested waits for a pick. Nothing falls back to the Writer.
 * A new link is shown once, for each person, after. Deciding each gate stays on its own form. Rendered while rows are
 * picked even when none can be sent, so a link just made stays on screen once its gates are out; the button shows only
 * when some can.
 */
export function SendGatesToExperts({
  rfpId,
  rows,
  left,
  people,
  ask,
  onDone,
  emailOn = false,
  departments,
  sendDepartment,
}: {
  rfpId: string;
  rows: AskableGate[];
  left: number;
  people: AskablePerson[];
  ask: GateAskAct;
  onDone: () => void;
  emailOn?: boolean;
  /** D-409: the departments to offer first; without them the dialog asks people only. */
  departments?: DepartmentChoice[];
  sendDepartment?: DepartmentSendAct;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ message: string; packets: GateAskPacket[]; send?: { send_id: string; department_id: string; name: string } } | null>(null);
  // D-409: departments first, nothing picked; "Someone else" opens the people pickers below.
  const offerDepartments = !!departments?.length && !!sendDepartment;
  const [target, setTarget] = useState<string>("");
  const toPeople = !offerDepartments || target === SOMEONE;
  const dept = offerDepartments && target && target !== SOMEONE ? departments!.find((d) => d.id === target) : undefined;
  // Who each group goes to, by group key. Unset means the group's pre-pick.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const router = useRouter();
  const groups = groupGates(rows, new Set(people.map((p) => p.id)));
  const whoFor = (key: string) => chosen[key] ?? groups.find((g) => g.key === key)?.to ?? "";
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? groups.find((g) => g.to === id)?.chosen?.name ?? groups.find((g) => g.to === id)?.expert?.name ?? "them";
  // One call per person: groups that end up with the same person go together.
  const byPerson = groups.reduce((m, g) => {
    const to = whoFor(g.key);
    if (to) m.set(to, [...(m.get(to) ?? []), ...g.gates]);
    return m;
  }, new Map<string, AskableGate[]>());
  // Gates nobody is picked for stay open and unasked; the press sends the rest, and needs at least one person.
  const unpicked = groups.filter((g) => !whoFor(g.key)).flatMap((g) => g.gates);
  const missing = offerDepartments && !target ? "Choose a department or someone else." : dept ? null : byPerson.size === 0 ? "Choose who to ask." : null;
  const still = unpicked.length ? ` ${unpicked.length === 1 ? `Gate ${unpicked[0].name} still needs` : `Gates ${labels(unpicked.map((g) => g.name))} still need`} someone.` : "";
  // D-300: when the experts' answers are due, picked as the links go.
  const usualDue = useUsualDueDay();
  const [due, setDue] = useState("");
  const verb = emailOn ? "Email" : "Make";
  const gates = rows.length === 1 ? "1 gate" : `${rows.length} gates`;
  const title = offerDepartments ? `Send ${gates}` : `${gates === "1 gate" ? "Ask an expert about a gate" : `Ask experts about ${gates}`}`;
  // Written out whole, so the help can name the button as it shows (lib/tour/labels.test.ts).
  const open1 = offerDepartments
    ? rows.length === 1
      ? "Send 1 gate"
      : `Send ${rows.length} gates`
    : emailOn
      ? rows.length === 1
        ? "Email link for 1 gate"
        : `Email links for ${rows.length} gates`
      : rows.length === 1
        ? "Make link for 1 gate"
        : `Make links for ${rows.length} gates`;
  const press = dept ? `Send to ${dept.name}` : offerDepartments && !target ? "Send" : byPerson.size === 1 ? `${verb} link for ${nameOf([...byPerson.keys()][0])}` : byPerson.size > 1 ? `${verb} ${byPerson.size} links` : `${verb} links`;
  // How many of the picked gates each department is suggested for: a quiet label, never a pick.
  const suggestedFor = (id: string) => rows.filter((r) => r.department === id).length;
  const options = people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }));
  const submitDepartment = (d: DepartmentChoice) => {
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("requirement_ids", rows.map((r) => r.id).join(","));
      fd.set("department_id", d.id);
      fd.set("due", due || usualDue);
      const r = await sendDepartment!(rfpId, fd);
      if (!r.ok) {
        router.refresh();
        return setError(r.message);
      }
      if (r.send_id) return setSent({ message: r.message, packets: [], send: { send_id: r.send_id, department_id: d.id, name: d.name } });
      toast(r.message);
      setOpen(false);
      onDone();
    });
  };
  const submit = () => {
    if (dept) return submitDepartment(dept);
    setError(null);
    start(async () => {
      const { said, packets, refused } = await pressGates(rfpId, byPerson, ask, nameOf, due || usualDue);
      router.refresh();
      const message = said.join(" ") + still;
      if (refused.length) setError(refused.join(" "));
      // A new link shows until the dialog closes, so the rows stay picked until then.
      if (packets.length) return setSent({ message, packets });
      if (refused.length) return;
      toast(message.trim());
      setOpen(false);
      onDone();
    });
  };
  const close = (next: boolean) => {
    setOpen(next);
    if (!next && sent) onDone();
  };
  return (
    <>
      {rows.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setError(null);
            setSent(null);
            setChosen({});
            setTarget("");
            setDue("");
            setOpen(true);
          }}
        >
          {open1}
        </Button>
      )}
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="sm:max-w-md">
          {sent?.send ? (
            <div className="grid gap-4">
              <DialogHeader>
                <DialogTitle>Sent to {sent.send.name}</DialogTitle>
                <DialogDescription className="text-pretty">{sent.message}</DialogDescription>
              </DialogHeader>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-table text-muted-foreground">Download for {sent.send.name}:</span>
                {(["xlsx", "docx"] as const).map((f) => (
                  <a key={f} className={buttonVariants({ variant: "outline", size: "sm" })} href={`/rfps/${rfpId}/requirements/gates-export?send=${encodeURIComponent(sent.send!.send_id)}&department=${encodeURIComponent(sent.send!.department_id)}&format=${f}`}>
                    {f === "xlsx" ? "Excel" : "Word"}
                  </a>
                ))}
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => close(false)}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          ) : sent ? (
            <div className="grid gap-4">
              <DialogHeader>
                <DialogTitle>{linksTitle(sent.packets)}</DialogTitle>
                <DialogDescription className="text-pretty">{sent.message}</DialogDescription>
              </DialogHeader>
              {sent.packets.map((p) => (
                <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk kept={p.again} />
              ))}
              {error && <FormError>{error}</FormError>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => close(false)}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!pending && rows.length && !missing) submit();
              }}
            >
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription className="text-pretty">
                  {offerDepartments && (dept || !target) ? "A department gets an Excel or Word file to email, and a person gets a link." : emailOn ? "The app emails them the link." : "Nothing sends: you paste the link."} Deciding the gate stays here.
                </DialogDescription>
              </DialogHeader>
              {offerDepartments && (
                <div className="grid gap-1.5">
                  <span id="gate-send-to" className="text-table font-semibold">
                    Send to
                  </span>
                  <ChoiceList
                    labelledBy="gate-send-to"
                    value={target}
                    onValueChange={setTarget}
                    choices={[
                      ...departments!.map((d) => {
                        const n = suggestedFor(d.id);
                        return {
                          value: d.id,
                          label: d.name,
                          trailing: n ? <SuggestedTag /> : undefined,
                          // The tag says "suggested" once; the hint adds words only when it fits some of the gates, not all.
                          hint: [n && n < rows.length ? `Suggested for ${n} of ${rows.length}` : null, d.members ? null : "No members on People yet. You can still send."].filter(Boolean).join(" · ") || undefined,
                        };
                      }),
                      // D-470: the person choice says it makes a link, so the link is never one guess away (Nikki, 10 Nov).
                      { value: SOMEONE, label: "A person", hint: "Signet makes a link to copy." },
                    ]}
                  />
                </div>
              )}
              {toPeople && (
              <ul className="grid gap-4 text-table">
                {groups.map((g) => {
                  const id = `gate-ask-${g.key.replace(":", "-") || "none"}`;
                  const changed = g.to && whoFor(g.key) !== g.to;
                  return (
                    <li key={g.key || "none"} className="grid min-w-0 gap-1.5">
                      <label htmlFor={id} className="font-semibold">
                        {g.gates.length === 1 ? "Gate" : "Gates"} {labels(g.gates.map((x) => x.name))}
                      </label>
                      <ChoiceSelect id={id} value={whoFor(g.key)} onValueChange={(v) => setChosen((c) => ({ ...c, [g.key]: v }))} placeholder="Choose who to ask" options={options} aria-describedby={`${id}-why`} />
                      <p id={`${id}-why`} className="text-meta text-pretty text-muted-foreground">
                        {!whoFor(g.key)
                          ? `${g.expert || g.chosen ? "" : "Nobody is saved for this subject area. "}${g.gates.length === 1 ? "This gate stays" : `These ${g.gates.length} gates stay`} open and unasked until you pick someone.`
                          : g.chosen
                            ? changed
                              ? `Set on the row as who confirms we can comply: ${g.chosen.name}.`
                              : "Set on the row as who confirms we can comply."
                            : changed
                              ? `Suggested: ${g.expert!.name}, covers ${g.expert!.area}.`
                              : g.expert
                                ? `Suggested: covers ${g.expert.area}.`
                                : "Chosen by you."}
                      </p>
                    </li>
                  );
                })}
              </ul>
              )}
              <ExpertDue value={due || usualDue} onChange={setDue} label={offerDepartments && target !== SOMEONE ? "Reply by" : undefined} />
              {left > 0 && <p className="text-meta text-pretty text-muted-foreground">{left === 1 ? "1 other selected row is not sent" : `${left} other selected rows are not sent`}: not an open gate.</p>}
              {error && <FormError>{error}</FormError>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton missing={missing} pending={pending} keys={null} primary={false}>
                  {press}
                </SubmitButton>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
