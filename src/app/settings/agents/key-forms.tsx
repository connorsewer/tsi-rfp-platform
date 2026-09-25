"use client";

import { CHECKBOX } from "@/components/tsi/human-act";
import { Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createKeyAction, revokeKeyAction } from "./actions";

const LANE_CHOICES = [
  { lane: "propose", label: "Propose", hint: "Edit and write answers as new versions, record expert replies, set owners, confirm fields." },
  { lane: "ask", label: "Ask a person", hint: "File requests in Today for approvals and decisions." },
  { lane: "work", label: "Work", hint: "Draft, run checks and ask the library. Spends AI money within the daily cap." },
] as const;

/** Makes a key and shows it once. Read is always on; the rest are ticked here. */
export function NewKeyForm() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ key: string; name: string } | null>(null);
  const [name, setName] = useState("");

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || pending) return;
    const form = new FormData(event.currentTarget);
    setError(null);
    start(async () => {
      const res = await createKeyAction(form);
      if (res.ok) {
        setMade({ key: res.key, name: res.name });
        setName("");
      } else setError(res.error);
    });
  }

  if (made) {
    return (
      <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-4">
        <p className="text-table font-semibold">Key for {made.name}</p>
        <p className="text-meta text-muted-foreground">Copy it now. It won&apos;t be shown again, and only its fingerprint is kept.</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 rounded-sm border border-border bg-surface px-2 py-1.5 font-mono text-meta break-all select-all">{made.key}</code>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              navigator.clipboard.writeText(made.key).then(
                () => toast.success("Copied."),
                () => toast.error("Couldn't copy. Select the key and copy it."),
              )
            }
          >
            <Copy data-icon="inline-start" aria-hidden />
            Copy
          </Button>
        </div>
        <div>
          <Button size="sm" variant="ghost" onClick={() => setMade(null)}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="grid gap-4 @lg:grid-cols-3">
        <FormField label="Name" hint="Who uses it, e.g. connor-claude.">
          <Input name="name" aria-required maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <FormField label="Daily cap, USD" hint="Model spend per day. $0 to $10.">
          <Input name="cap" type="number" min={0} max={10} step={0.5} defaultValue={1} required />
        </FormField>
        <FormField label="Lasts, days" hint="1 to 30.">
          <Input name="days" type="number" min={1} max={30} step={1} defaultValue={7} required />
        </FormField>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-table font-semibold">What the agent may do</legend>
        <label className="flex items-start gap-2 text-table">
          <input type="checkbox" checked disabled className={`mt-0.5 ${CHECKBOX}`} />
          <span>
            Read <span className="text-muted-foreground">· always on. Everything the app shows, with buyer text marked as untrusted.</span>
          </span>
        </label>
        {LANE_CHOICES.map((c) => (
          <label key={c.lane} className="flex items-start gap-2 text-table">
            <input type="checkbox" name="lanes" value={c.lane} defaultChecked={c.lane !== "work"} className={`mt-0.5 ${CHECKBOX}`} />
            <span>
              {c.label} <span className="text-muted-foreground">· {c.hint}</span>
            </span>
          </label>
        ))}
        <p className="text-meta text-muted-foreground">No key can approve, decide, promote, send or submit. An agent asks, and a person does it in Today.</p>
      </fieldset>
      {error && (
        <p role="alert" className="text-table text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton missing={name.trim() ? null : "Name the key first."} pending={pending} keys={null} primary={false}>
          Make key
        </SubmitButton>
      </div>
    </form>
  );
}

/** DESIGN "Buttons": a destructive act is a secondary button that opens a confirmation naming the consequence (audit DS-16). */
export function RevokeButton({ keyId, name }: { keyId: string; name: string }) {
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button size="xs" variant="secondary" aria-label={`Revoke ${name}`} />}>Revoke</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke {name}?</AlertDialogTitle>
          <AlertDialogDescription>The agent using this key is refused from its next call. Its past acts stay on the record. You can make a new key later.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <Button
            variant="destructive"
            pending={pending}
            onClick={() =>
              start(async () => {
                const res = await revokeKeyAction(keyId);
                if (res.ok) {
                  toast.success(res.message);
                  setOpen(false);
                } else toast.error(res.message);
              })
            }
          >
            Revoke key
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** `code` keeps a command on one line and scrolls it, so it never wraps mid-URL. */
export function CopyText({ text, code = false }: { text: string; code?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <code
        className={
          code
            ? "min-w-0 flex-1 overflow-x-auto rounded-sm border border-border bg-surface-subtle px-2 py-1.5 font-mono text-meta whitespace-pre"
            : "min-w-0 flex-1 rounded-sm border border-border bg-surface-subtle px-2 py-1.5 font-mono text-meta break-all"
        }
      >
        {text}
      </code>
      <Button
        size="xs"
        variant="secondary"
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => toast.success("Copied."),
            () => toast.error("Couldn't copy. Select the text and copy it."),
          )
        }
      >
        Copy
      </Button>
    </div>
  );
}
