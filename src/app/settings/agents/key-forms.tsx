"use client";

import { CHECKBOX } from "@/components/tsi/human-act";
import { Copy, Ellipsis } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useKeys } from "@/components/shell/keymap";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { TableCell, TableFullRow, TableRow } from "@/components/ui/table";
import { MAX_KEY_CAP_USD as MAX_CAP, MAX_KEY_DAYS as MAX_DAYS } from "@/lib/agent/key-limits";
import { monthDay } from "@/lib/format/date";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { createKeyAction, revokeKeyAction, updateKeyAction } from "./actions";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";
import { DAY_MS } from "@/lib/time/day";

const LANE_CHOICES = [
  { lane: "propose", label: "Propose", hint: "Edit and write answers as new versions, record expert replies, set owners, confirm fields." },
  { lane: "ask", label: "Request a decision", hint: "File requests in Today for approvals and decisions a person makes." },
  { lane: "work", label: "Work", hint: "Draft, run checks and ask the library. Spends AI money within the daily cap." },
] as const;

/** Makes a key and shows it once. Read is always on; a super admin ticks the rest here (G-04). */
export function NewKeyForm({ canGrant }: { canGrant: boolean }) {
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
        {!canGrant && <p className="text-meta text-muted-foreground">Your key reads only. A super admin can give an agent more.</p>}
        {canGrant && LANE_CHOICES.map((c) => (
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
        <FormError>
          {error}
        </FormError>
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
function RevokeButton({ keyId, name }: { keyId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return <RevokeDialog keyId={keyId} name={name} open={open} setOpen={setOpen} trigger />;
}

/** The confirmation, opened by its own button or, for a super admin, from the row's menu. */
function RevokeDialog({ keyId, name, open, setOpen, trigger = false }: { keyId: string; name: string; open: boolean; setOpen: (open: boolean) => void; trigger?: boolean }) {
  const [pending, start] = useTransition();
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {trigger && <AlertDialogTrigger render={<Button size="xs" variant="secondary" aria-label={`Revoke ${name}`} />}>Revoke</AlertDialogTrigger>}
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

export interface KeyRowView {
  key_id: string;
  name: string;
  hint: string;
  lanes: string[];
  /** "$0.40 of $1.00". */
  today: string;
  cap_usd: number;
  expires_at: string;
  /** The Expires cell: the day, or Expired or Revoked. */
  expires: string;
  last_used: string;
  live: boolean;
  /** A super admin's note under the name: who granted its lanes, or that its person can't sign in (#395 L2, L3). */
  note?: string;
}

const dayWord = (ms: number) => monthDay(new Date(ms).toISOString());

/**
 * D-113 (AE-4). A key's row. A super admin changes a live key's name, lanes, daily cap and
 * expiry in place: the row menu opens the row as a form, Save keeps it, Esc puts it back. The secret
 * never comes back to the page. A super admin revokes from the same menu; anyone else sees Revoke on their own keys only (G-04).
 */
export function KeyRow({ k, canEdit, canRevoke }: { k: KeyRowView; canEdit: boolean; canRevoke: boolean }) {
  const [editing, setEditing] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  if (editing)
    return (
      <KeyEditRow
        k={k}
        close={() => {
          setEditing(false);
          // Focus goes back to the row's menu, which opened the edit (interaction.md, Focus 4).
          requestAnimationFrame(() => menuRef.current?.focus());
        }}
      />
    );
  return (
    <TableRow className={k.live ? undefined : "text-muted-foreground"}>
      <TableCell>
        <span className="font-semibold whitespace-nowrap">{k.name}</span>
        <span className="block font-mono text-meta text-muted-foreground">{k.hint}…</span>
        {k.note && <span className="block text-meta text-muted-foreground">{k.note}</span>}
        {/* While the Last used column is off, the name carries it. */}
        <span className="block text-meta whitespace-nowrap text-muted-foreground @xl:hidden">{k.last_used === "Never" ? "Never used" : `Used ${k.last_used}`}</span>
      </TableCell>
      <TableCell>{k.lanes.join(", ")}</TableCell>
      <TableCell className="text-right whitespace-nowrap tabular-nums">{k.today}</TableCell>
      <TableCell>{k.expires}</TableCell>
      <TableCell hide="xl">{k.last_used}</TableCell>
      <TableCell className="text-right">
        {k.live &&
          (canEdit ? (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={menuRef}
                  aria-label={`More for ${k.name}`}
                  render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground data-popup-open:bg-surface-hover" />}
                >
                  <Ellipsis aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto min-w-44">
                  <DropdownMenuItem onClick={() => setEditing(true)}>Change name, lanes, cap or expiry</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => setRevoking(true)}>
                    Revoke key
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <RevokeDialog keyId={k.key_id} name={k.name} open={revoking} setOpen={setRevoking} />
            </>
          ) : (
            canRevoke && <RevokeButton keyId={k.key_id} name={k.name} />
          ))}
      </TableCell>
    </TableRow>
  );
}

function KeyEditRow({ k, close }: { k: KeyRowView; close: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Whole days left, so saving without touching the field leaves the expiry where it is.
  const [openedAt] = useState(() => Date.now());
  const daysLeft = Math.min(MAX_DAYS, Math.max(1, Math.ceil((Date.parse(k.expires_at) - openedAt) / DAY_MS)));
  const [name, setName] = useState(k.name);
  const [lanes, setLanes] = useState<string[]>(k.lanes.filter((l) => l !== "read"));
  const [cap, setCap] = useState(String(k.cap_usd));
  const [days, setDays] = useState(String(daysLeft));
  const ref = useRef<HTMLFormElement>(null);
  const ids = useId();

  const daysChanged = days.trim() !== String(daysLeft);
  const sameLanes = [...lanes].sort().join() === k.lanes.filter((l) => l !== "read").sort().join();
  const dirty = name.trim() !== k.name || !sameLanes || Number(cap) !== k.cap_usd || daysChanged;
  useUnsavedGuard(dirty, `Your changes to ${k.name} aren't saved.`);
  useKeys([{ keys: "escape", label: "Cancel the change", run: close }], { within: ref, group: "Agent keys" });

  const missing = !name.trim() ? "Name the key." : cap.trim() === "" ? "Set a daily cap." : days.trim() === "" ? "Say how many days it lasts." : null;
  const n = Number(days);
  const endsOn = daysChanged && Number.isInteger(n) && n >= 1 && n <= MAX_DAYS ? `Expires ${dayWord(openedAt + n * DAY_MS)}.` : `Expires ${dayWord(Date.parse(k.expires_at))}.`;

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    start(async () => {
      const res = await withAdmin(updateKeyAction)({
        key_id: k.key_id,
        name,
        lanes,
        daily_cap_usd: Number(cap),
        ...(daysChanged ? { days: n } : {}),
      });
      if (!res.ok) return setError(res.message);
      toast.success(res.message);
      close();
      router.refresh();
    });
  }

  return (
    <TableFullRow colSpan={6} className="py-3">
      <form ref={ref} onSubmit={onSubmit} aria-label={`Change ${k.name}`} className="flex flex-col gap-4">
        <div className="grid gap-4 @md:grid-cols-2">
          <FormField label="Name" hint={`Its key starts ${k.hint}. It isn't shown again.`} className="@md:col-span-2">
            <Input aria-required maxLength={40} autoComplete="off" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField label="Daily cap, USD" hint={`$0 to $${MAX_CAP}.`}>
            <Input type="number" inputMode="decimal" min={0} max={MAX_CAP} step={0.5} value={cap} onChange={(e) => setCap(e.target.value)} />
          </FormField>
          <FormField label="Lasts, days from today" hint={`1 to ${MAX_DAYS}. ${endsOn}`}>
            <Input type="number" inputMode="numeric" min={1} max={MAX_DAYS} step={1} value={days} onChange={(e) => setDays(e.target.value)} />
          </FormField>
        </div>
        <fieldset className="flex flex-col gap-2" aria-describedby={`${ids}-lanes`}>
          <legend className="mb-1 text-table font-semibold">What the agent may do</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="flex items-center gap-2 text-table text-muted-foreground">
              <input type="checkbox" checked disabled className={CHECKBOX} />
              Read
            </label>
            {LANE_CHOICES.map((c) => (
              <Tip key={c.lane} plain text={c.hint}><label className="flex items-center gap-2 text-table">
                <input
                  type="checkbox"
                  className={CHECKBOX}
                  checked={lanes.includes(c.lane)}
                  onChange={(e) => setLanes((prev) => (e.target.checked ? [...prev, c.lane] : prev.filter((l) => l !== c.lane)))}
                />
                {c.label}
              </label></Tip>
            ))}
          </div>
          <p id={`${ids}-lanes`} className="text-meta text-muted-foreground">
            A lane taken away stops at the agent&apos;s next call.
          </p>
        </fieldset>
        {error && (
          <FormError>
            {error}
          </FormError>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton missing={missing} pending={pending} keys={null} primary={false}>
            Save changes
          </SubmitButton>
          <Button type="button" size="sm" variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      </form>
    </TableFullRow>
  );
}

/** `code` keeps a command on one line and cuts it with an ellipsis (B F24); Copy still copies the whole string. */
export function CopyText({ text, code = false }: { text: string; code?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <code
        title={code ? text : undefined}
        className={
          code
            ? "block min-w-0 flex-1 truncate rounded-sm border border-border bg-surface-subtle px-2 py-1.5 font-mono text-meta"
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
