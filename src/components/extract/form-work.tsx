"use client";

import { Ellipsis } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { addExpertCopyAction, linkFormAction, sendFormAction, takeBackFormAction } from "@/app/rfps/[rfp_id]/requirements/actions";
import { copyExpertReminder } from "@/app/today/remind-actions";
import { FormError } from "@/components/tsi/form-error";
import { LateMark } from "@/components/tsi/deadline-chip";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ExpertDue, useUsualDueDay } from "@/components/write/expert-due";
import { LinkBox } from "@/components/write/link-box";
import type { OwnerPerson } from "@/components/write/owner-sheet";
import type { FormWorkView } from "@/lib/forms/form-work";
import type { GateAskPacket } from "./gate-ask";

/** One of the row's own acts (Mark provided, Attach, Remove from list…), listed under More so the row keeps one main button. */
export type MoreAct = { label: string; onClick: () => void };

/** Copy reminder's message for the expert who has the form, as Today would copy it (D-304). */
export type FormReminder = { text: string; copied: boolean };

const first = (name: string) => name.split(" ")[0];
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });

type Refusal = { message: string; act: "take_back" | "link" } | null;

/**
 * D-412. A form on Forms and exhibits as a work list: where it stands, one main button chosen by its state, and
 * the rest under More. Copy back (a copy came back, not used yet) takes Use this copy; Late takes Copy reminder;
 * With an expert keeps Copy reminder quiet until it is near or late; Not sent takes Send…, or Link to the RFP…
 * while it has no pages. A refusal carries its next step as a button in the message itself.
 */
export function FormWork({
  rfpId,
  formId,
  name,
  work: w,
  people,
  reminder,
  canEdit,
  provided,
  more = [],
}: {
  rfpId: string;
  formId: string;
  name: string;
  work: FormWorkView;
  people: OwnerPerson[];
  reminder?: FormReminder;
  canEdit: boolean;
  provided: boolean;
  more?: MoreAct[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal>(null);
  const [linking, setLinking] = useState(false);
  const [sending, setSending] = useState(false);
  const who = w.with ? first(w.with.person) : null;

  const run = (act: (rfp_id: string, fd: FormData) => Promise<{ ok: boolean; message: string; next?: string }>, fields: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("required_artifact_id", formId);
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    setError(null);
    setRefusal(null);
    start(async () => {
      const r = await act(rfpId, fd);
      if (!r.ok) return r.next === "take_back" || r.next === "link" ? setRefusal({ message: r.message, act: r.next }) : setError(r.message);
      toast(r.message);
      router.refresh();
    });
  };
  const takeBack = () => run(takeBackFormAction);
  const putCopy = (id: string) =>
    start(async () => {
      setError(null);
      const r = await addExpertCopyAction(rfpId, id, formId);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      router.refresh();
    });
  const copyReminder = () =>
    start(async () => {
      if (!reminder || !w.with) return;
      try {
        await navigator.clipboard.writeText(reminder.text);
      } catch {
        return void toast.error("The browser did not let Signet copy the text. Copy the reminder on Today instead.");
      }
      const fd = new FormData();
      fd.set("person_id", w.with.person_id);
      const r = await copyExpertReminder(fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      router.refresh();
    });
  // Send to someone else while the form is out: Take back comes first, said with its button.
  const sendElsewhere = () => (w.with ? setRefusal({ message: `${w.with.person} has this form. Take it back first.`, act: "take_back" }) : setSending(true));
  const link = () => (w.with ? setRefusal({ message: `${w.with.person} has this form. Take it back first.`, act: "take_back" }) : setLinking(true));

  const copy = w.copies[0];
  const main = !canEdit
    ? null
    : w.state === "copy_back" && copy
      ? { label: "Use this copy", act: () => putCopy(copy.id), solid: true }
      : (w.state === "late" || w.state === "with") && reminder
        ? { label: reminder.copied ? "Remind again" : "Copy reminder", act: copyReminder, solid: w.state === "late" }
        : w.state === "not_sent" && (!w.place || w.place.gone)
          ? { label: "Link to the RFP…", act: link, solid: true }
          : w.state === "not_sent"
            ? { label: "Send…", act: () => setSending(true), solid: true }
            : null;

  const line: React.ReactNode[] = [];
  if (w.state === "copy_back" && copy) line.push(`${copy.person} sent back ${copy.file_name}, ${day(copy.sent_at)}`);
  else if (w.with) line.push(`With ${w.with.person} since ${day(w.with.since)}${w.with.due_at ? ` · reply by ${day(w.with.due_at)}` : ""}`);
  else if (w.declined) line.push(`${w.declined.person} says it is not theirs to fill in${w.declined.words ? `: ${w.declined.words}` : ""}`);
  if (w.place && !w.place.gone) line.push(w.place.pages.replace(/^p/, "P"));
  else if (!w.place && w.state !== "in_bid") line.push("Not linked to the RFP yet");

  return (
    <>
      <span className="flex flex-wrap items-center gap-2">
        {/* Late is the app's one late mark (D-332); the other states are quiet chips, In the bid the supports one. */}
        {w.state === "late" ? (
          <LateMark words={w.words} />
        ) : (
          <GovernanceChip family={w.state === "in_bid" ? "supports" : "neutral"} label={w.words} icon={w.state === "in_bid" ? "circle-check" : "circle-dashed"} />
        )}
        {main && (
          <Button size="xs" variant={main.solid ? "default" : "outline"} className="pointer-coarse:min-h-11 pointer-coarse:px-3" disabled={pending} onClick={main.act}>
            {main.label}
          </Button>
        )}
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={`More for ${name}`} render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground pointer-coarse:size-11" />}>
              <Ellipsis aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-48">
              {w.place && !w.place.gone && <DropdownMenuItem onClick={() => router.push(w.place!.requirement_id ? `/rfps/${rfpId}/requirements?req=${w.place!.requirement_id}` : `/rfps/${rfpId}/requirements?file=${w.place!.package_item_id}`)}>View pages</DropdownMenuItem>}
              {/* While the form is out, Take back comes first: a new place or a second send would refuse. */}
              {!provided && !w.with && w.place && <DropdownMenuItem onClick={link}>Link to the RFP…</DropdownMenuItem>}
              {!provided && !w.with && w.place && !w.place.gone && <DropdownMenuItem onClick={sendElsewhere}>{w.declined || w.copies.length ? "Send to someone else…" : "Send…"}</DropdownMenuItem>}
              {w.with && <DropdownMenuItem onClick={takeBack}>{provided ? `Close ${who}'s send` : "Take back"}</DropdownMenuItem>}
              {w.state !== "copy_back" && w.copies.length > 0 && !provided && w.copies.map((c) => <DropdownMenuItem key={c.id} onClick={() => putCopy(c.id)}>Use {c.file_name}</DropdownMenuItem>)}
              {more.map((m) => (
                <DropdownMenuItem key={m.label} onClick={m.onClick}>
                  {m.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
      {line.length > 0 && <span className="text-meta text-muted-foreground">{line.join(" · ")}</span>}
      {/* A form in the bid that got another copy back says so on its own line. */}
      {provided && w.copies.length > 0 && <span className="text-meta text-muted-foreground">{w.copies.length === 1 ? "1 more copy back, not used" : `${w.copies.length} more copies back, not used`}</span>}
      {w.place?.gone && (
        <Refused message="Its place in the RFP was removed. Link again." act="Link" onAct={() => setLinking(true)} pending={pending} />
      )}
      {refusal && <Refused message={refusal.message} act={refusal.act === "take_back" ? "Take back" : "Link"} onAct={refusal.act === "take_back" ? takeBack : () => (setRefusal(null), setLinking(true))} pending={pending} />}
      {error && <FormError inline className="text-meta">{error}</FormError>}
      {linking && <LinkForm rfpId={rfpId} formId={formId} name={name} work={w} onClose={() => setLinking(false)} />}
      {sending && <SendForm rfpId={rfpId} formId={formId} name={name} work={w} people={people} onClose={() => setSending(false)} onRefused={(r) => setRefusal(r)} />}
    </>
  );
}

/** A refusal with its next step as a button in the message itself (Design, D-412). */
function Refused({ message, act, onAct, pending }: { message: string; act: string; onAct: () => void; pending: boolean }) {
  return (
    <span role="status" className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-table">
      <span className="min-w-0 text-pretty">{message}</span>
      <Button size="xs" variant="outline" className="pointer-coarse:min-h-11" disabled={pending} onClick={onAct}>
        {act}
      </Button>
    </span>
  );
}

/** Link to the RFP: the person chooses where the form is, closest first, and its first and last page. */
function LinkForm({ rfpId, formId, name, work: w, onClose }: { rfpId: string; formId: string; name: string; work: FormWorkView; onClose: () => void }) {
  const router = useRouter();
  const places = w.places;
  const key = (p: { package_item_id: string; requirement_id: string | null }) => `${p.package_item_id}:${p.requirement_id ?? ""}`;
  const start0 = w.place && !w.place.gone ? places.find((p) => key(p) === key(w.place!)) : places.find((p) => p.best);
  const [pick, setPick] = useState(start0 ? key(start0) : "");
  const chosen = places.find((p) => key(p) === pick) ?? null;
  const [from, setFrom] = useState(String(w.place && !w.place.gone ? w.place.from_page : (chosen?.from_page ?? "")));
  const [to, setTo] = useState(String(w.place && !w.place.gone ? w.place.to_page : (chosen?.to_page ?? "")));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const choose = (k: string) => {
    setPick(k);
    const p = places.find((x) => key(x) === k);
    if (p) {
      setFrom(String(p.from_page));
      setTo(String(p.to_page));
    }
  };
  const submit = () => {
    if (!chosen) return setError("Choose where the form is in the RFP.");
    const fd = new FormData();
    fd.set("required_artifact_id", formId);
    fd.set("package_item_id", chosen.package_item_id);
    if (chosen.requirement_id) fd.set("heading_requirement_id", chosen.requirement_id);
    fd.set("from_page", from);
    fd.set("to_page", to);
    setError(null);
    start(async () => {
      const r = await linkFormAction(rfpId, fd);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      router.refresh();
      onClose();
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pending) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Link {name} to the RFP</DialogTitle>
            <DialogDescription>Choose where the form is in the RFP.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`place-${formId}`}>Place in the RFP</Label>
            <Select value={pick || null} onValueChange={(v) => choose(typeof v === "string" ? v : "")}>
              <SelectTrigger id={`place-${formId}`} className="w-full">
                <SelectValue placeholder="Choose a heading or a file">{chosen ? chosen.title : null}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {places.map((p) => (
                  <SelectItem key={key(p)} value={key(p)}>
                    <span className="min-w-0 truncate">
                      {p.title}
                      <span className="text-muted-foreground">
                        {" "}
                        · {p.requirement_id ? `${p.file}, ` : "the whole file, "}page {p.from_page}
                        {p.best ? " · Closest match" : ""}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor={`from-${formId}`}>From page</Label>
              <Input id={`from-${formId}`} inputMode="numeric" className="w-24" value={from} onChange={(e) => setFrom(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`to-${formId}`}>To page</Label>
              <Input id={`to-${formId}`} inputMode="numeric" className="w-24" value={to} onChange={(e) => setTo(e.target.value.replace(/\D/g, ""))} />
            </div>
          </div>
          {chosen?.page_count ? <p className="text-meta text-muted-foreground">{chosen.file} has {chosen.page_count} pages.</p> : null}
          {error && <FormError>{error}</FormError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" pending={pending}>
              Link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Send: one expert, a reply-by day, and the link shown once after, as every expert send shows it. */
function SendForm({ rfpId, formId, name, work: w, people, onClose, onRefused }: { rfpId: string; formId: string; name: string; work: FormWorkView; people: OwnerPerson[]; onClose: () => void; onRefused: (r: Refusal) => void }) {
  const router = useRouter();
  const usual = useUsualDueDay();
  const [person, setPerson] = useState("");
  const [due, setDue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ message: string; packets: GateAskPacket[] } | null>(null);
  const [pending, start] = useTransition();
  const chosen = people.find((p) => p.id === person) ?? null;
  const submit = () => {
    if (!chosen) return setError("Choose who fills it in.");
    const fd = new FormData();
    fd.set("required_artifact_id", formId);
    fd.set("sme_person_id", chosen.id);
    fd.set("due", due || usual);
    setError(null);
    start(async () => {
      const r = (await sendFormAction(rfpId, fd)) as { ok: boolean; message: string; next?: string; packets?: GateAskPacket[] };
      router.refresh();
      if (!r.ok) {
        if (r.next === "take_back" || r.next === "link") {
          onRefused({ message: r.message, act: r.next });
          return onClose();
        }
        return setError(r.message);
      }
      if (r.packets?.length) return setSent({ message: r.message, packets: r.packets });
      toast(r.message);
      onClose();
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {sent ? (
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Sent to {chosen?.name ?? "the expert"}</DialogTitle>
              <DialogDescription className="text-pretty">{sent.message}</DialogDescription>
            </DialogHeader>
            {sent.packets.map((p) => (
              <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk />
            ))}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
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
              <DialogTitle>Send {name} to an expert</DialogTitle>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`expert-${formId}`}>Expert</Label>
              <Select value={person || null} onValueChange={(v) => setPerson(typeof v === "string" ? v : "")}>
                <SelectTrigger id={`expert-${formId}`} className="w-full">
                  <SelectValue placeholder="Choose a person">{chosen ? chosen.name : null}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {people.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <span className="min-w-0 truncate">
                        {p.name}
                        {p.department ? <span className="text-muted-foreground"> · {p.department}</span> : null}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <ExpertDue value={due || usual} onChange={setDue} label="Reply by" />
            <p className="text-meta text-pretty text-muted-foreground">
              {chosen ? first(chosen.name) : "They"} get{chosen ? "s" : ""} {w.place?.pages ?? "its pages"} to fill in, and an Upload completed copy button. Signet keeps the file and does not read it.
            </p>
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" pending={pending}>
                Send
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
