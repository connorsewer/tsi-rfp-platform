"use client";

import { Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { formatDateTime } from "@/components/rfp/dates";
import { useZone } from "@/components/shell/zone";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";

type Linked = { ok: boolean; message: string; path?: string; expires_at?: string };
type Said = { ok: boolean; message: string };

export interface ShownLink {
  review_id: string;
  person: string;
  sequence: number | null;
  /** The link shows an earlier version than the page does. */
  newer: boolean;
  made: string;
  expires_at: string;
  state: "open" | "expired" | "revoked";
}

/**
 * Share the summary with one person on the People list by a read-only link (D-018, D-176). The
 * person is chosen, never preselected. The link is shown once, here, and nothing is sent: the
 * maker pastes it into their own email or Teams. Making a new one for the same person withdraws
 * their earlier link.
 */
export function ShareSummary({ people, sequence, share }: { people: Array<{ id: string; name: string; department: string | null }>; sequence: number; share: (input: { person_id: string; sequence: number }) => Promise<Linked> }) {
  const zone = useZone();
  const router = useRouter();
  const [person, setPerson] = useState("");
  const [missing, setMissing] = useState(false);
  const [result, setResult] = useState<(Linked & { who: string }) | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const ids = { who: useId(), url: useId() };
  const url = result?.ok && result.path && typeof window !== "undefined" ? `${window.location.origin}${result.path}` : "";

  if (result?.ok && url) {
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.url} className="text-table">
          Link for {result.who}
        </label>
        <div className="flex gap-2">
          <input id={ids.url} readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-control min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-subtle px-2 font-mono text-meta" />
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            <Copy aria-hidden />
            {copied ? "Copied" : "Copy link"}
          </Button>
        </div>
        <p role="status" className="text-meta text-pretty text-muted-foreground">
          Nothing was sent: paste it into an email or Teams. It opens this version of the summary and nothing else, even after a newer one is made, with no account, and stops working on {formatDateTime(result.expires_at ?? null, zone)}. This is the only time it&rsquo;s shown.
        </p>
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => (setResult(null), setPerson(""), setCopied(false))}>
          Share with someone else
        </Button>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!person) return setMissing(true);
        const who = people.find((p) => p.id === person)?.name ?? "them";
        start(async () => {
          const r = await share({ person_id: person, sequence });
          setResult({ ...r, who });
          router.refresh();
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.who} className="text-table">
          Share with
        </label>
        <ChoiceSelect id={ids.who} value={person} onValueChange={(v) => (setPerson(v), setMissing(false))} placeholder="Choose a person" options={people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }))} />
      </div>
      {result && !result.ok && (
        <FormError className="text-pretty">{result.message}</FormError>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="outline" pending={pending}>
          Make link
        </Button>
        {missing && !person && (
          <FormError inline className="text-meta">
            Choose a person first.
          </FormError>
        )}
      </div>
    </form>
  );
}

const STATE: Record<ShownLink["state"], string> = { open: "Open", expired: "Expired", revoked: "Withdrawn" };

/** Who the summary was shared with, newest first. Writers can withdraw an open link. Rows run flush to the foot of the Share card's padded body (D-206: rows live in the card, split by divider). */
export function SharedLinks({ links, withdraw }: { links: ShownLink[]; withdraw: ((review_id: string) => Promise<Said>) | null }) {
  const zone = useZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  if (!links.length) return null;
  return (
    <ul className="-mx-4 -mb-4 flex flex-col divide-y divide-divider border-t border-divider">
      {links.map((l) => (
        <li key={l.review_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-table">
          <span className="min-w-0 flex-1">
            {l.person}
            <span className="text-muted-foreground">
              {" "}
              {l.newer ? " · an earlier version" : ""} · from {l.made}
              {l.state === "open" ? ` · until ${formatDateTime(l.expires_at, zone)}` : ""}
            </span>
          </span>
          <span className={l.state === "open" ? "text-foreground" : "text-muted-foreground"}>{STATE[l.state]}</span>
          {withdraw && l.state === "open" && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              pending={pending && busy === l.review_id}
              onClick={() =>
                start(async () => {
                  setBusy(l.review_id);
                  const r = await withdraw(l.review_id);
                  toast(r.message);
                  router.refresh();
                })
              }
            >
              Withdraw
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
