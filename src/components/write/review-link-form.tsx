"use client";

import { Segmented } from "@/components/tsi/sub-nav";
import { Copy } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { formatDateTime } from "@/components/rfp/dates";
import { usePolicy } from "@/components/policy/policy-provider";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { RecordsAs, submitOnModEnter } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";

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

/**
 * One send-for-review form, for one answer or entry and for a batch from the
 * Library. Who reviews (never preselected), what they should check, and when it's due.
 */
export function ReviewRequestFields({
  people,
  reviewer,
  onReviewer,
  ask,
  onAsk,
  due,
  onDue,
  placeholder = "Confirm MFA coverage and service-account exceptions.",
}: {
  people: Array<{ id: string; name: string; department: string | null }>;
  reviewer: string;
  onReviewer: (id: string) => void;
  ask: string;
  onAsk: (v: string) => void;
  due: string;
  onDue: (ymd: string) => void;
  placeholder?: string;
}) {
  const linkDays = usePolicy("review_link_expiry_days").value;
  const ids = { who: useId(), ask: useId() };
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.who} className="text-table">
          Reviewer
        </label>
        <ChoiceSelect id={ids.who} value={reviewer} onValueChange={onReviewer} placeholder="Choose a person" options={people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }))} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.ask} className="text-table">
          What they should check
        </label>
        <Textarea id={ids.ask} value={ask} onChange={(e) => onAsk(e.target.value)} className="min-h-16" placeholder={placeholder} />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-table">Due</legend>
        {/* A few named days instead of a month-first date field. */}
        <Segmented
          label="Due"
          value={DUE_CHOICES.find((c) => (c.days === null ? "" : dayFromNow(c.days)) === due)?.label ?? ""}
          onValueChange={(l) => {
            const c = DUE_CHOICES.find((x) => x.label === l);
            if (c) onDue(c.days === null ? "" : dayFromNow(c.days));
          }}
          options={DUE_CHOICES.map((c) => ({ value: c.label, label: c.label }))}
        />
        <p className="text-meta text-muted-foreground">
          {due ? `Due ${dayWords(due)}. ` : ""}The link stops working after {linkDays} days.
        </p>
      </fieldset>
    </>
  );
}

/** What a send-for-review still needs, in words. */
export function reviewMissing(reviewer: string, ask: string): string | null {
  return !reviewer ? "Choose a reviewer." : !ask.trim() ? "Say what the reviewer should check." : null;
}

type Result = { ok: boolean; message: string; path?: string; expires_at?: string; emailed_to?: string | null };

/**
 * D-018. A review link for one answer version and one named reviewer. The link is shown
 * once; with email on (D-142) it also goes to the reviewer by email. The reviewer is chosen by a
 * person, never preselected, unless the person pressed "Ask <owner> to confirm" (`preset`).
 */
export function ReviewLinkForm({
  people,
  version,
  create,
  noun = "answer",
  preset,
}: {
  people: Array<{ id: string; name: string; department: string | null }>;
  version: number;
  /** What the link opens, in the copy: an RFP answer or a library entry. */
  noun?: "answer" | "entry";
  create: (input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => Promise<Result>;
  /** The reviewer and the ask the person picked by pressing "Ask <owner> to confirm". */
  preset?: { reviewer: string; ask: string };
}) {
  const zone = useZone();
  const [reviewer, setReviewer] = useState(preset?.reviewer ?? "");
  const [ask, setAsk] = useState(preset?.ask ?? "");
  const [due, setDue] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const ids = { url: useId() };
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
          {result.emailed_to ? `Emailed to ${result.emailed_to}.` : "You send it: paste it into your own email."} It opens this {noun} only, records the reviewer by name, and stops working on {formatDateTime(result.expires_at ?? null, zone)} or once they record a review. This is the only time the link is shown.
        </p>
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => (setResult(null), setReviewer(preset?.reviewer ?? ""), setAsk(preset?.ask ?? ""), setDue(""), setCopied(false))}>
          Make another
        </Button>
      </div>
    );
  }

  const missing = reviewMissing(reviewer, ask);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        // The primary stays pressable and says what's missing (SubmitButton), rather than going gray.
        if (missing || pending) return;
        start(async () => setResult(await create({ reviewer_person_id: reviewer, requested_action: ask, due_at: due || undefined })));
      }}
      onKeyDown={(e) => submitOnModEnter(e)}
    >
      <ReviewRequestFields people={people} reviewer={reviewer} onReviewer={setReviewer} ask={ask} onAsk={setAsk} due={due} onDue={setDue} />
      {result && !result.ok && <FormError>{result.message}</FormError>}
      <div className="flex flex-col items-start gap-2.5">
        <RecordsAs actorName="you" />
        <SubmitButton missing={missing} pending={pending} primary={false}>
          Make review link
        </SubmitButton>
      </div>
    </form>
  );
}
