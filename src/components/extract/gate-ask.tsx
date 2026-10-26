"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Avatar } from "@/components/tsi/avatar";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ExpertDue, useUsualDueDay } from "@/components/write/expert-due";
import { LinkBox } from "@/components/write/link-box";

export type GateAskPacket = { path: string; expires_at: string; reviewer: string; gates: number; emailed_to: string | null };
export type GateAskAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; packets?: GateAskPacket[] }>;

/** A picked open gate and the person who owns its row. */
export type AskableGate = { id: string; name: string; owner: { id: string; name: string } };

/** "4.1, 4.2 and 4.5", or the first three and a count. */
function labels(xs: string[]): string {
  if (xs.length > 4) return `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more`;
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/**
 * D-235: the picked open gates go to the experts who own their rows, one link per person for the RFP (D-212). The dialog
 * names who gets which gates before anything goes; a new link is shown once, for each person, after. Deciding each gate
 * stays on its own form. Rendered while rows are picked even when none can be sent, so a link just made stays on screen
 * once its gates are out; the button shows only when some can.
 */
export function SendGatesToExperts({ rfpId, rows, left, ask, onDone, emailOn = false }: { rfpId: string; rows: AskableGate[]; left: number; ask: GateAskAct; onDone: () => void; emailOn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ message: string; packets: GateAskPacket[] } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  // D-300: when the experts' answers are due, picked as the links go.
  const usualDue = useUsualDueDay();
  const [due, setDue] = useState("");
  const people = [...rows.reduce((m, r) => m.set(r.owner.id, { ...r.owner, gates: [...(m.get(r.owner.id)?.gates ?? []), r.name] }), new Map<string, { id: string; name: string; gates: string[] }>()).values()];
  const verb = emailOn ? "Email" : "Make";
  const gates = rows.length === 1 ? "1 gate" : `${rows.length} gates`;
  const title = people.length === 1 ? `${gates === "1 gate" ? "A gate" : gates[0].toUpperCase() + gates.slice(1)} for ${people[0].name}` : `${gates[0].toUpperCase() + gates.slice(1)} for ${people.length} experts`;
  const press = people.length === 1 ? `${verb} link for ${people[0].name}` : `${verb} ${people.length} links`;
  const submit = () => {
    setError(null);
    const fd = new FormData();
    fd.set("requirement_ids", rows.map((r) => r.id).join(","));
    fd.set("due", due || usualDue);
    start(async () => {
      const r = await ask(rfpId, fd);
      router.refresh();
      if (!r.ok) return setError(r.message);
      // A new link shows until the dialog closes, so the rows stay picked until then.
      if (r.packets?.length) return setSent({ message: r.message, packets: r.packets });
      toast(r.message);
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
            setDue("");
            setOpen(true);
          }}
        >
          {verb} {rows.length === 1 ? "link for 1 gate" : `links for ${rows.length} gates`}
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
                if (!pending && rows.length) submit();
              }}
            >
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription className="text-pretty">
                  Each expert gets their gates on their one expert link. For each gate they read the RFP&rsquo;s words and say whether TSI can meet it, or what it would take. {emailOn ? "The app emails it to them." : "Nothing sends: you paste the link."} Deciding the gate stays here.
                </DialogDescription>
              </DialogHeader>
              <ul className="grid gap-2 text-table">
                {people.map((p) => (
                  <li key={p.id} className="flex min-w-0 items-start gap-2">
                    <Avatar name={p.name} id={p.id} size="xs" decorative className="mt-0.5" />
                    <span className="min-w-0">
                      <b className="font-semibold">{p.name}</b>
                      <span className="text-muted-foreground">
                        {" · "}
                        {p.gates.length === 1 ? "Gate" : `${p.gates.length} gates:`} {labels(p.gates)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <ExpertDue value={due || usualDue} onChange={setDue} />
              {left > 0 && <p className="text-meta text-pretty text-muted-foreground">{left === 1 ? "1 other picked row isn't sent" : `${left} other picked rows aren't sent`}: not an open gate, no owner, or already out to its owner.</p>}
              {error && <FormError>{error}</FormError>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton missing={null} pending={pending} keys={null} primary={false}>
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
