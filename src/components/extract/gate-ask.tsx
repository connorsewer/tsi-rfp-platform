"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ExpertDue, useUsualDueDay } from "@/components/write/expert-due";
import { LinkBox } from "@/components/write/link-box";

export type GateAskPacket = { path: string; expires_at: string; reviewer: string; gates: number; emailed_to: string | null };
export type GateAskAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; packets?: GateAskPacket[] }>;

/** A picked open gate and the expert its subject area suggests, if anyone is on file (D-302). */
export type AskableGate = { id: string; name: string; expert: { id: string; name: string; area: string } | null; /** People it is already out to and still open. */ out: string[] };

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

/** Someone on People the dialog can name. */
export type AskablePerson = { id: string; name: string; department: string | null };

/** "4.1, 4.2 and 4.5", or the first three and a count. */
function labels(xs: string[]): string {
  if (xs.length > 4) return `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more`;
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/**
 * D-235, D-302: the picked open gates go to the people this dialog names, one link per person for the RFP (D-212).
 * Gates are grouped by the expert their subject area suggests, and that expert is pre-picked with the reason; the person
 * can change who for any group, and a group with nobody suggested waits for a pick. Nothing falls back to the Writer.
 * A new link is shown once, for each person, after. Deciding each gate stays on its own form. Rendered while rows are
 * picked even when none can be sent, so a link just made stays on screen once its gates are out; the button shows only
 * when some can.
 */
export function SendGatesToExperts({ rfpId, rows, left, people, ask, onDone, emailOn = false }: { rfpId: string; rows: AskableGate[]; left: number; people: AskablePerson[]; ask: GateAskAct; onDone: () => void; emailOn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ message: string; packets: GateAskPacket[] } | null>(null);
  // Who each group goes to, by its suggested expert's id ("" for gates nobody is suggested for). Unset means the suggestion.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const router = useRouter();
  const groups = [...rows.reduce((m, r) => {
    const key = r.expert?.id ?? "";
    const g = m.get(key) ?? { key, expert: r.expert, gates: [] as AskableGate[] };
    g.gates.push(r);
    return m.set(key, g);
  }, new Map<string, { key: string; expert: AskableGate["expert"]; gates: AskableGate[] }>()).values()].sort((a, b) => (a.key === "" ? 1 : b.key === "" ? -1 : 0));
  const whoFor = (key: string) => chosen[key] ?? key;
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? groups.find((g) => g.expert?.id === id)?.expert?.name ?? "them";
  // One call per person: groups that end up with the same person go together.
  const byPerson = groups.reduce((m, g) => {
    const to = whoFor(g.key);
    if (to) m.set(to, [...(m.get(to) ?? []), ...g.gates]);
    return m;
  }, new Map<string, AskableGate[]>());
  // Gates nobody is picked for stay open and unasked; the press sends the rest, and needs at least one person.
  const unpicked = groups.filter((g) => !whoFor(g.key)).flatMap((g) => g.gates);
  const missing = byPerson.size === 0 ? "Choose who to ask." : null;
  const still = unpicked.length ? ` ${unpicked.length === 1 ? `Gate ${unpicked[0].name} still needs` : `Gates ${labels(unpicked.map((g) => g.name))} still need`} someone.` : "";
  // D-300: when the experts' answers are due, picked as the links go.
  const usualDue = useUsualDueDay();
  const [due, setDue] = useState("");
  const verb = emailOn ? "Email" : "Make";
  const gates = rows.length === 1 ? "1 gate" : `${rows.length} gates`;
  const title = `${gates === "1 gate" ? "Ask an expert about a gate" : `Ask experts about ${gates}`}`;
  // Written out whole, so the help can name the button as it shows (lib/tour/labels.test.ts).
  const open1 = emailOn ? (rows.length === 1 ? "Email link for 1 gate" : `Email links for ${rows.length} gates`) : rows.length === 1 ? "Make link for 1 gate" : `Make links for ${rows.length} gates`;
  const press = byPerson.size === 1 ? `${verb} link for ${nameOf([...byPerson.keys()][0])}` : byPerson.size > 1 ? `${verb} ${byPerson.size} links` : `${verb} links`;
  const options = people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }));
  const submit = () => {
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
            setDue("");
            setOpen(true);
          }}
        >
          {open1}
        </Button>
      )}
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="sm:max-w-md">
          {sent ? (
            <div className="grid gap-4">
              <DialogHeader>
                <DialogTitle>{sent.packets.length === 1 ? "Link made" : `${sent.packets.length} links made`}</DialogTitle>
                <DialogDescription className="text-pretty">{sent.message}</DialogDescription>
              </DialogHeader>
              {sent.packets.map((p) => (
                <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk />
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
                  Each person gets their gates on their one expert link. For each gate they read the RFP&rsquo;s words and say whether TSI can meet it, or what it would take. {emailOn ? "The app emails it to them." : "Nothing sends: you paste the link."} Deciding the gate stays here.
                </DialogDescription>
              </DialogHeader>
              <ul className="grid gap-4 text-table">
                {groups.map((g) => {
                  const id = `gate-ask-${g.key || "none"}`;
                  const changed = g.expert && whoFor(g.key) !== g.expert.id;
                  return (
                    <li key={g.key || "none"} className="grid min-w-0 gap-1.5">
                      <label htmlFor={id} className="font-semibold">
                        {g.gates.length === 1 ? "Gate" : "Gates"} {labels(g.gates.map((x) => x.name))}
                      </label>
                      <ChoiceSelect id={id} value={whoFor(g.key)} onValueChange={(v) => setChosen((c) => ({ ...c, [g.key]: v }))} placeholder="Choose who to ask" options={options} aria-describedby={`${id}-why`} />
                      <p id={`${id}-why`} className="text-meta text-pretty text-muted-foreground">
                        {!whoFor(g.key)
                          ? `${g.expert ? "" : "Nobody is saved for this subject area. "}${g.gates.length === 1 ? "This gate stays" : `These ${g.gates.length} gates stay`} open and unasked until you pick someone.`
                          : changed
                            ? `Suggested: ${g.expert!.name}, covers ${g.expert!.area}.`
                            : g.expert
                              ? `Suggested: covers ${g.expert.area}.`
                              : "Picked by you."}
                      </p>
                    </li>
                  );
                })}
              </ul>
              <ExpertDue value={due || usualDue} onChange={setDue} />
              {left > 0 && <p className="text-meta text-pretty text-muted-foreground">{left === 1 ? "1 other picked row is not sent" : `${left} other picked rows are not sent`}: not an open gate.</p>}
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
