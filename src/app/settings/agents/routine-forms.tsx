"use client";

import { CHECKBOX, RADIO_RING } from "@/components/tsi/human-act";
import { Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/tsi/form-field";
import { withAdmin } from "@/components/shell/admin-prompt";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Playbook } from "@/lib/agent/playbooks";
import { cn } from "@/lib/utils";
import { removeHookAction, setHookAction, setRoutineAction, testHookAction } from "./actions";
import { FormError } from "@/components/tsi/form-error";

type Format = "signed_json" | "claude_routine";

export interface WakeAddressView {
  format: Format;
  url: string;
  host: string;
  token_hint: string | null;
  status_line: string;
  off_reason: string | null;
}

const FORMATS: Array<{ value: Format; label: string; hint: string }> = [
  {
    value: "claude_routine",
    label: "A Claude routine",
    hint: "Paste the routine's API trigger URL and token.",
  },
  {
    value: "signed_json",
    label: "Your own endpoint",
    hint: "We post signed JSON to an https address.",
  },
];

function copy(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied."),
    () => toast.error("Couldn't copy. Select the text and copy it."),
  );
}

/** One wake address per key. A signed endpoint's secret is shown once, like a key. */
export function WakeAddressForm({ keyId, current }: { keyId: string; current: WakeAddressView | null }) {
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(!current);
  const [format, setFormat] = useState<Format>(current?.format ?? "claude_routine");
  const [url, setUrl] = useState(current?.url ?? "");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    start(async () => {
      const res = await withAdmin(setHookAction)({ key_id: keyId, url, format, token });
      if (!res.ok) return setError(res.message);
      toast.success(res.message);
      setToken("");
      setSecret(res.secret ?? null);
      setEditing(false);
    });
  }

  // Which act is running, so its button alone shows the Spinner.
  const [busy, setBusy] = useState<"test" | "remove" | null>(null);
  const act = (which: "test" | "remove", fn: () => Promise<{ ok: boolean; message: string; admin?: boolean }>) => {
    setBusy(which);
    start(async () => {
      const res = await withAdmin(fn)();
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    });
  };

  if (secret) {
    return (
      <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-4">
        <p className="text-table font-semibold">Signing secret</p>
        <p className="text-meta text-muted-foreground">
          Copy it to your endpoint now. It won&apos;t be shown again. Check each post&apos;s X-RFX-Signature: v1= then the HMAC-SHA256 of the timestamp, a dot and the body.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 rounded-sm border border-border bg-surface px-2 py-1.5 font-mono text-meta break-all select-all">{secret}</code>
          <Button size="sm" variant="secondary" onClick={() => copy(secret)}>
            <Copy data-icon="inline-start" aria-hidden />
            Copy
          </Button>
        </div>
        <div>
          <Button size="sm" variant="ghost" onClick={() => setSecret(null)}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  if (current && !editing) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-table">
          <span className="font-semibold">{current.format === "claude_routine" ? "Claude routine" : "Your endpoint"}</span>
          <span className="text-muted-foreground"> · {current.host}</span>
          {current.token_hint && <span className="font-mono text-meta text-muted-foreground"> · {current.token_hint}…</span>}
        </p>
        {current.off_reason ? (
          <FormError quiet className="text-meta">
            {current.off_reason}
          </FormError>
        ) : (
          <p className="text-meta text-muted-foreground">{current.status_line}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="xs" variant="secondary" disabled={(pending && busy !== "test") || !!current.off_reason} pending={pending && busy === "test"} onClick={() => act("test", () => testHookAction(keyId))}>
            Send a test
          </Button>
          <Button size="xs" variant="ghost" disabled={pending} onClick={() => setEditing(true)}>
            {current.off_reason ? "Save again" : "Change"}
          </Button>
          <Button size="xs" variant="ghost" disabled={pending && busy !== "remove"} pending={pending && busy === "remove"} onClick={() => act("remove", () => removeHookAction(keyId))}>
            Remove
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-1.5">
        <legend className="sr-only">Where to send wake-ups</legend>
        {FORMATS.map((f) => (
          <label key={f.value} className="flex items-start gap-2 text-table">
            <input type="radio" name={`format-${keyId}`} value={f.value} checked={format === f.value} onChange={() => setFormat(f.value)} className={`mt-0.5 size-4 ${RADIO_RING}`} />
            <span>
              {f.label} <span className="text-muted-foreground">· {f.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <FormField label={format === "claude_routine" ? "API trigger URL" : "Address"}>
        <Input
          type="url"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={format === "claude_routine" ? "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire" : "https://"}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </FormField>
      {format === "claude_routine" && (
        <FormField label="Token" hint={current?.token_hint ? "Leave blank to keep the saved one." : "Shown once when you generate it on the routine."}>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={current?.token_hint ? `${current.token_hint}…` : "sk-ant-oat01-…"}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </FormField>
      )}
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      <div className="flex gap-2">
        <SubmitButton missing={url.trim() ? null : "Enter the address."} pending={pending} keys={null} primary={false} className="h-7">
          Save address
        </SubmitButton>
        {current && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

export interface RoutineRowView {
  playbook: Playbook;
  title: string;
  when: string;
  scheduled: boolean;
  on: boolean;
  at_time: string;
  days: number[];
  /** Lanes the key lacks for this playbook, in words. */
  missing: string | null;
  status: string | null;
}

const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** D-255. `canEdit` false: the row reads as it is, with nothing to press (a super admin changes it). */
function RoutineRow({ keyId, row, canWake, canEdit }: { keyId: string; row: RoutineRowView; canWake: boolean; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [on, setOn] = useState(row.on);
  const [at, setAt] = useState(row.at_time);
  const [days, setDays] = useState(row.days);

  function save(next: { on: boolean; at_time?: string; days?: number[] }) {
    start(async () => {
      const res = await withAdmin(setRoutineAction)({
        key_id: keyId,
        playbook: row.playbook,
        on: next.on,
        at_time: next.at_time ?? at,
        days: next.days ?? days,
      });
      if (!res.ok) {
        toast.error(res.message);
        setOn(row.on);
      }
    });
  }

  const id = `routine-${keyId}-${row.playbook}`;
  return (
    <li className="flex flex-col gap-2 py-3">
      <label htmlFor={id} className="flex min-w-0 items-start gap-2 text-table">
        <input
          id={id}
          type="checkbox"
          checked={on}
          disabled={pending || !canEdit}
          onChange={(e) => {
            setOn(e.target.checked);
            save({ on: e.target.checked });
          }}
          className={`mt-0.5 ${CHECKBOX}`}
        />
        <span className="min-w-0">
          <span className="font-semibold">{row.title}</span>
          <span className="block text-meta text-muted-foreground">
            {row.when}
            {row.missing && ` · ${row.missing}`}
            {on && row.status && ` · ${row.status}`}
            {on && !canWake && " · waits for a wake address"}
          </span>
        </span>
      </label>
      {row.scheduled && on && (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          <Input
            type="time"
            aria-label={`${row.title}: time`}
            className="h-8 w-28"
            value={at}
            disabled={pending || !canEdit}
            onChange={(e) => setAt(e.target.value)}
            onBlur={() => at !== row.at_time && save({ on: true, at_time: at })}
          />
          <div role="group" aria-label={`${row.title}: days`} className="flex gap-1">
            {DAY_LETTERS.map((letter, i) => {
              const d = i + 1;
              const picked = days.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={picked}
                  aria-label={DAY_NAMES[i]}
                  disabled={pending || !canEdit}
                  onClick={() => {
                    const next = picked ? days.filter((x) => x !== d) : [...days, d].sort();
                    if (!next.length) return;
                    setDays(next);
                    save({ on: true, days: next });
                  }}
                  className={cn(
                    "size-8 rounded-sm border text-meta font-semibold transition-colors outline-none focus-visible:focus-ring disabled:cursor-default",
                    picked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-muted-foreground hover:bg-surface-subtle",
                  )}
                >
                  {letter}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </li>
  );
}

export function RoutineList({ keyId, rows, canWake, canEdit }: { keyId: string; rows: RoutineRowView[]; canWake: boolean; canEdit: boolean }) {
  return (
    <>
      {!canEdit && <p className="text-meta text-muted-foreground">A super admin changes these.</p>}
      <ul className="flex flex-col divide-y divide-border">
        {rows.map((r) => (
          <RoutineRow key={r.playbook} keyId={keyId} row={r} canWake={canWake} canEdit={canEdit} />
        ))}
      </ul>
    </>
  );
}

export function CopyBlock({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2">
      <p className="min-w-0 flex-1 rounded-sm border border-border bg-surface-subtle px-2 py-1.5 text-meta text-pretty">{text}</p>
      <Button size="xs" variant="secondary" onClick={() => copy(text)}>
        Copy
      </Button>
    </div>
  );
}
