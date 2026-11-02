"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { ExpertDue, useUsualDueDay } from "@/components/write/expert-due";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LinkBox } from "@/components/write/link-box";
import type { SendItem, SendTargets } from "@/lib/review/expert-document-targets";
import type { GateAskPacket } from "./gate-ask";

export type SendTarget = { package_item_id: string; heading_requirement_id?: undefined } | { heading_requirement_id: string; package_item_id?: undefined };
export type SendAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; packets?: GateAskPacket[] }>;
type FormAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstName = (name: string) => name.split(" ")[0];

/** "9.F, 9.G and 10.B", or the first three and a count. */
function labels(xs: string[]): string {
  if (xs.length > 4) return `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more`;
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/** The rows a target covers, as the dialog counts them. */
function inRange(t: SendTargets, target: SendTarget): SendItem[] {
  return target.package_item_id ? t.items.filter((i) => i.file === target.package_item_id) : t.items.filter((i) => i.id !== target.heading_requirement_id && i.headings.includes(target.heading_requirement_id!));
}

/** The dialog's title: a heading's own words, with its file as a second line, or the file alone. */
function targetHead(t: SendTargets, target: SendTarget): { name: string; file: string | null } {
  if (target.package_item_id) return { name: targetTitle(t, target), file: null };
  const h = t.headings.find((x) => x.id === target.heading_requirement_id);
  return { name: h?.name || h?.title || "the section", file: (h?.file && t.files.find((f) => f.id === h.file)?.title) || null };
}

export function targetTitle(t: SendTargets, target: SendTarget): string {
  if (target.package_item_id) return t.files.find((f) => f.id === target.package_item_id)?.title ?? "the file";
  const h = t.headings.find((x) => x.id === target.heading_requirement_id);
  const file = h?.file ? t.files.find((f) => f.id === h.file)?.title : null;
  return h ? (file ? `${file}, ${h.title}` : h.title) : "the section";
}

/**
 * D-270: a file, or a heading's section, sent whole to one expert, on their expert link (D-273). The dialog counts what
 * they get as the person is picked, in the expert's words; rows someone else owns have their own card ("Add X too" keeps
 * the owner's item, "Move to X" makes X the owner); and each person is asked to answer and confirm, or only to confirm.
 * A new link shows once after, with an offer to list the document on Forms when the response has to include it.
 */
export function SendToExpert({
  rfpId,
  target: given,
  targets,
  send,
  addForm,
  emailOn = false,
  open,
  onOpenChange,
}: {
  rfpId: string;
  target: SendTarget | null;
  targets: SendTargets;
  send: SendAct;
  addForm?: FormAct;
  emailOn?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [what, setWhat] = useState<string>("");
  const target = useMemo<SendTarget | null>(() => given ?? (what.startsWith("file:") ? { package_item_id: what.slice(5) } : what.startsWith("heading:") ? { heading_requirement_id: what.slice(8) } : null), [given, what]);
  const [pick, setPick] = useState<string>("");
  const [ask, setAsk] = useState<"answer_and_confirm" | "confirm_only">("answer_and_confirm");
  const [others, setOthers] = useState<"add" | "move">("add");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ message: string; packets: GateAskPacket[] } | null>(null);
  const [listed, setListed] = useState(false);
  // D-300: when the expert's answers are due, picked as the link goes.
  const usualDue = useUsualDueDay();
  const [due, setDue] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  const person_id = pick.replace(/^(area|person):/, "").replace(/^[^|]*\|/, "");
  const person = targets.people.find((p) => p.id === person_id) ?? null;
  const title = target ? targetTitle(targets, target) : "";
  const head = target ? targetHead(targets, target) : null;
  const fileRows = target?.package_item_id ? (targets.files.find((f) => f.id === target.package_item_id)?.rows ?? 0) : null;
  const whole = fileRows === 0;
  // D-312: a section with nothing to answer or decide goes as one gate row under its heading.
  const heading = target?.heading_requirement_id ? targets.headings.find((h) => h.id === target.heading_requirement_id) : undefined;
  const section = heading?.section ?? null;
  const confirmAdds = !!heading?.confirm_adds;

  const count = useMemo(() => {
    if (!target || !person) return null;
    const rows = inRange(targets, target);
    const already = rows.filter((r) => r.out_to.includes(person.id));
    const rest = rows.filter((r) => !r.out_to.includes(person.id));
    // D-302: only a gate has someone else to take it from; a question is asked and keeps its Writer.
    const elsewhere = rest.filter((r) => r.kind === "gate" && r.owner && r.owner.id !== person.id);
    const mine = rest.filter((r) => !elsewhere.includes(r));
    const going = [...mine, ...elsewhere];
    return { rows, already, elsewhere, gates: going.filter((r) => r.kind === "gate").length, questions: going.filter((r) => r.kind === "question").length };
  }, [targets, target, person]);

  const held = !!person && !!target && targets.held.some((h) => h.person_id === person.id && (target.heading_requirement_id ? h.heading_requirement_id === target.heading_requirement_id : !h.heading_requirement_id && h.package_item_id === target.package_item_id));
  const owners = count ? [...new Set(count.elsewhere.map((r) => r.owner!.name))] : [];
  const nothing = !!count && !whole && section !== "adds" && count.rows.length === 0;

  const reset = () => {
    setDue("");
    setWhat("");
    setPick("");
    setAsk("answer_and_confirm");
    setOthers("add");
    setError(null);
    setSent(null);
    setListed(false);
  };
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) reset();
  };

  const submit = () => {
    if (!target || !person) return;
    setError(null);
    const fd = new FormData();
    if (target.package_item_id) fd.set("package_item_id", target.package_item_id);
    else fd.set("heading_requirement_id", target.heading_requirement_id!);
    fd.set("sme_person_id", person.id);
    fd.set("others", others);
    fd.set("ask_kind", ask);
    fd.set("due", due || usualDue);
    start(async () => {
      const r = await send(rfpId, fd);
      router.refresh();
      if (!r.ok) return setError(r.message);
      if (r.packets?.length || addForm) return setSent({ message: r.message, packets: r.packets ?? [] });
      toast(r.message);
      close(false);
    });
  };

  const listOnForms = () => {
    if (!addForm || !target) return;
    const fd = new FormData();
    fd.set("name", title);
    start(async () => {
      const r = await addForm(rfpId, fd);
      router.refresh();
      if (!r.ok) return setError(r.message);
      setListed(true);
    });
  };

  const who = person ? firstName(person.name) : "";
  const summary = (() => {
    if (!count || !person) return null;
    if (whole) return { head: `${who} gets the whole document to read, with one question`, body: `“Can TSI accept it as written?” It goes on the list of mandatory requirements, open until someone decides it.` };
    if (section === "adds") return { head: `${who} gets the whole section to read, with one question`, body: `“Can TSI accept it as written?” Nothing in this section is a gate or a question, so one gate row is added under its heading. It goes on the list of mandatory requirements, open until someone decides it.` };
    if (section === "has") return { head: `${who} gets the whole section to read, with one question`, body: `“Can TSI accept it as written?” ${!owners.length ? "The gate row is already under its heading." : owners.length === 1 ? `${owners[0]} owns the gate and is asked too. ${who} is asked as well.` : `${labels(owners)} own the gate and are asked too. ${who} is asked as well.`}` };
    // D-353: no row in the section is a gate, so its one answer goes on one gate row that stands for the section.
    if (ask === "confirm_only" && confirmAdds) return { head: `${who} gets the whole section to read, with one question`, body: `“Can TSI accept it as written?” No row in this section is a gate, so one gate row is added under its heading. When the gate passes, the mandatory rows in this section count as met. A row that has its own gate keeps its own gate.` };
    if (ask === "confirm_only") return { head: `${who} gets one question for all of it`, body: `"Can TSI meet everything in this section?" ${who} sees its rows to read, answers nothing else, and owns none of them.` };
    const total = count.gates + count.questions + count.already.length;
    const parts = [count.gates ? `${plural(count.gates, "gate")} (${who} will see "Can TSI meet this?")` : null, count.questions ? plural(count.questions, "question") : null, count.already.length ? `${plural(count.already.length, "item")} already on their link` : null].filter(Boolean);
    return { head: `${who} gets ${plural(total, "thing")} on their expert link, in the document's order`, body: `${parts.join(", ")}. The rest is shown to read.` };
  })();

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        {sent ? (
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Sent to {person?.name ?? "the expert"}</DialogTitle>
              <DialogDescription className="text-pretty">{sent.message}</DialogDescription>
            </DialogHeader>
            {sent.packets.map((p) => (
              <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk />
            ))}
            {addForm && target?.package_item_id && (
              <div className="grid gap-1.5 rounded-md border border-border p-3">
                <p className="text-table text-pretty">Does the response have to include {title}, signed or filled in? List it on Forms so it is not missed at submission.</p>
                {listed ? (
                  <p className="text-meta text-muted-foreground">Listed on Forms.</p>
                ) : (
                  <Button type="button" size="sm" variant="outline" className="w-fit" disabled={pending} onClick={listOnForms}>
                    List {title} on Forms
                  </Button>
                )}
              </div>
            )}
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
              if (!pending) submit();
            }}
          >
            <DialogHeader>
              <DialogTitle className="pr-8 text-pretty">{head ? <>Send &ldquo;{head.name}&rdquo; to an expert</> : "Send to an expert"}</DialogTitle>
              {head?.file && <p className="-mt-1 text-table text-pretty text-muted-foreground">{head.file}</p>}
              <DialogDescription className="text-pretty">
                They see it whole on their one expert link, in the document&rsquo;s order, and answer as they go. {emailOn ? "The app emails them the link." : "Nothing sends: you paste the link."}
              </DialogDescription>
            </DialogHeader>
            {!given && (
              <div className="grid gap-1.5">
                <Label htmlFor="send-expert-what">What to send</Label>
                <Select value={what || null} onValueChange={(v) => setWhat(typeof v === "string" ? v : "")}>
                  <SelectTrigger id="send-expert-what" className="w-full">
                    <SelectValue placeholder="Choose a file or a section">{target ? title : null}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>A whole file</SelectLabel>
                      {targets.files.map((f) => (
                        <SelectItem key={f.id} value={`file:${f.id}`}>
                          <span className="min-w-0 truncate">
                            {f.title}
                            {f.rows === 0 && <span className="text-muted-foreground"> · not read for requirements</span>}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                    {targets.headings.length > 0 && <SelectSeparator />}
                    {targets.headings.length > 0 && (
                      <SelectGroup>
                        <SelectLabel>One heading&rsquo;s section</SelectLabel>
                        {targets.headings.map((h) => (
                          <SelectItem key={h.id} value={`heading:${h.id}`}>
                            <span className="min-w-0 truncate">{h.title}</span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    )}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="send-expert-who">Who reviews it</Label>
              <Select value={pick || null} onValueChange={(v) => setPick(typeof v === "string" ? v : "")}>
                <SelectTrigger id="send-expert-who" className="w-full">
                  <SelectValue placeholder="Choose an area or a person">{person ? person.name : null}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {targets.areas.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>By area</SelectLabel>
                      {targets.areas.map((a) => (
                        <SelectItem key={a.key} value={`area:${a.key}|${a.person.id}`}>
                          <span className="min-w-0 truncate">
                            {a.label} · {a.note ?? a.person.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {targets.areas.length > 0 && <SelectSeparator />}
                  <SelectGroup>
                    <SelectLabel>Anyone on People</SelectLabel>
                    {targets.people.map((p) => (
                      <SelectItem key={p.id} value={`person:${p.id}`}>
                        <span className="min-w-0 truncate">
                          {p.name}
                          {p.department ? <span className="text-muted-foreground"> · {p.department}</span> : null}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            {person && !whole && !section && (
              <div className="grid gap-1.5">
                <span className="text-table font-semibold">What {who} does</span>
                <RadioGroup value={ask} onValueChange={(v) => setAsk(v === "confirm_only" ? "confirm_only" : "answer_and_confirm")} className="gap-2">
                  <Label className="flex items-center gap-2 font-normal">
                    <RadioGroupItem value="answer_and_confirm" />
                    Answer questions and confirm
                  </Label>
                  <Label className="flex items-center gap-2 font-normal">
                    <RadioGroupItem value="confirm_only" />
                    Only confirm we can comply
                  </Label>
                </RadioGroup>
              </div>
            )}
            {summary && !held && !nothing && (
              <div className="grid gap-1 rounded-md bg-muted/50 p-3">
                <p className="text-table font-semibold text-pretty">{summary.head}</p>
                <p className="text-meta text-pretty text-muted-foreground">{summary.body}</p>
              </div>
            )}
            {held && <FormError>{title} is already on {person!.name}&rsquo;s link. Close that review first to send it again.</FormError>}
            {nothing && <FormError>Nothing there is open to send: every gate is decided.</FormError>}
            {count && !held && !whole && !section && ask === "answer_and_confirm" && count.elsewhere.length > 0 && (
              <div className="grid gap-2 rounded-md border border-border p-3">
                <p className="text-table text-pretty">
                  <b className="font-semibold">
                    {plural(count.elsewhere.length, "gate")} here {count.elsewhere.length === 1 ? "is" : "are"} {labels(owners)}&rsquo;s to confirm
                  </b>
                  <span className="text-muted-foreground"> · {labels(count.elsewhere.map((r) => r.label))}</span>
                </p>
                <RadioGroup value={others} onValueChange={(v) => setOthers(v === "move" ? "move" : "add")} className="gap-2">
                  <Label className="flex items-center gap-2 font-normal">
                    <RadioGroupItem value="add" />
                    Add {who} too
                  </Label>
                  <Label className="flex items-center gap-2 font-normal">
                    <RadioGroupItem value="move" />
                    Move to {who}
                  </Label>
                </RadioGroup>
                <p className="text-meta text-pretty text-muted-foreground">
                  {others === "add" ? `${labels(owners)} keep${owners.length === 1 ? "s" : ""} them and still get${owners.length === 1 ? "s" : ""} asked; ${who} is asked as well.` : `${who} confirms them instead. What ${labels(owners)} already has stays on their link.`}
                </p>
              </div>
            )}
            {target && person && !held && !nothing && <ExpertDue value={due || usualDue} onChange={setDue} />}
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <SubmitButton missing={!target ? "Choose what to send." : !person ? "Choose who reviews it." : held || nothing ? "Nothing to send." : null} pending={pending} keys={null}>
                {person ? `Make ${who}'s link` : "Make the link"}
              </SubmitButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
