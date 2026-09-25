"use client";

import { rovingKeys } from "@/components/tsi/roving";
import { Copy } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { formatDateTime } from "@/components/rfp/dates";
import { usePolicy } from "@/components/policy/policy-provider";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";

const DUE_CHOICES = [
  { label: "No date", days: null },
  { label: "Tomorrow", days: 1 },
  { label: "In 3 days", days: 3 },
  { label: "In a week", days: 7 },
] as const;

/** YYYY-MM-DD on the reviewer's calendar, `days` from today. */
function dayFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "Fri, Sep 25". */
function dayWords(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

type Result = { ok: boolean; message: string; path?: string; expires_at?: string };

/**
 * D-018. A review link for one answer version and one named reviewer. The link is shown
 * once; nothing sends. The reviewer is chosen by a person, never preselected.
 */
export function ReviewLinkForm({
  people,
  version,
  create,
  noun = "answer",
}: {
  people: Array<{ id: string; name: string; department: string | null }>;
  version: number;
  /** What the link opens, in the copy: an RFP answer or a library entry. */
  noun?: "answer" | "entry";
  create: (input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => Promise<Result>;
}) {
  const [reviewer, setReviewer] = useState("");
  const linkDays = usePolicy("review_link_expiry_days").value;
  const [ask, setAsk] = useState("");
  const [due, setDue] = useState("");
  const [missing, setMissing] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const ids = { who: useId(), ask: useId(), url: useId() };
  const url = result?.path && typeof window !== "undefined" ? `${window.location.origin}${result.path}` : "";

  if (result?.ok && url) {
    return (
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.url} className="text-table">
          Review link for version {version}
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
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <p role="status" className="text-meta text-muted-foreground">
          Nothing was sent. Paste it into your own email. It opens this {noun} only, records the reviewer by name, and stops working on {formatDateTime(result.expires_at ?? null)} or once they record a review. This is the only time the link is shown.
        </p>
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => (setResult(null), setReviewer(""), setAsk(""), setDue(""), setCopied(false))}>
          Make another
        </Button>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        // Audit RF-24: the primary stays pressable and says what's missing, rather than going gray.
        if (!reviewer) return setMissing(true);
        start(async () => setResult(await create({ reviewer_person_id: reviewer, requested_action: ask, due_at: due || undefined })));
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.who} className="text-table">
          Reviewer
        </label>
        <ChoiceSelect id={ids.who} value={reviewer} onValueChange={(v) => (setReviewer(v), setMissing(false))} placeholder="Choose a person" options={people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }))} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.ask} className="text-table">
          What you need from them
        </label>
        <Textarea id={ids.ask} value={ask} onChange={(e) => setAsk(e.target.value)} className="min-h-16" placeholder="Confirm MFA coverage and service-account exceptions." />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-table">Due</legend>
        {/* Audit RF-24: a few named days instead of a month-first date field. */}
        <div role="radiogroup" aria-label="Due" onKeyDown={(e) => rovingKeys(e, "radio")} className="flex flex-wrap gap-1.5">
          {DUE_CHOICES.map((c) => {
            const value = c.days === null ? "" : dayFromNow(c.days);
            const on = due === value;
            return (
              <button
                key={c.label}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                onClick={() => setDue(value)}
                className={cn(
                  "h-8 rounded-sm border px-2.5 text-table outline-none focus-visible:focus-ring",
                  on ? "border-foreground bg-surface-selected font-medium text-foreground" : "border-border-strong text-muted-foreground hover:text-foreground",
                )}
              >
                {c.label}
              </button>
            );
          })}
        </div>
        <p className="text-meta text-muted-foreground">
          {due ? `Due ${dayWords(due)}. ` : ""}The link stops working after {linkDays} days.
        </p>
      </fieldset>
      {result && !result.ok && (
        <p role="alert" className="text-table text-gov-contradicts">
          {result.message}
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
          {pending && <Spinner />}
          Make review link
        </Button>
        {missing && !reviewer && (
          <span role="alert" className="text-meta text-gov-contradicts">
            Choose a reviewer first.
          </span>
        )}
      </div>
    </form>
  );
}
