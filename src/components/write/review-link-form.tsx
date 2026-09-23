"use client";

import { Copy, LoaderCircle } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { formatDateTime } from "@/components/rfp/dates";
import { policy } from "@/config/policy";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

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
  const [ask, setAsk] = useState("");
  const [due, setDue] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const ids = { who: useId(), ask: useId(), due: useId(), url: useId() };
  const url = result?.path && typeof window !== "undefined" ? `${window.location.origin}${result.path}` : "";

  if (result?.ok && url) {
    return (
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.url} className="text-[13px] font-medium">
          Review link for version {version}
        </label>
        <div className="flex gap-2">
          <input id={ids.url} readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-(--control-h) min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-subtle px-2 font-mono text-xs" />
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
        <p role="status" className="text-xs text-muted-foreground">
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
        if (!reviewer) return;
        start(async () => setResult(await create({ reviewer_person_id: reviewer, requested_action: ask, due_at: due || undefined })));
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.who} className="text-[13px] font-medium">
          Reviewer
        </label>
        <select
          id={ids.who}
          value={reviewer}
          onChange={(e) => setReviewer(e.target.value)}
          className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-focus"
        >
          <option value="" disabled>
            Choose a person
          </option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.department ? `${p.name}, ${p.department}` : p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.ask} className="text-[13px] font-medium">
          What you need from them
        </label>
        <Textarea id={ids.ask} value={ask} onChange={(e) => setAsk(e.target.value)} className="min-h-16" placeholder="Confirm MFA coverage and service-account exceptions." />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.due} className="text-[13px] font-medium">
          Due (optional)
        </label>
        <input id={ids.due} type="date" value={due} onChange={(e) => setDue(e.target.value)} className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-[13px]" />
        <p className="text-xs text-muted-foreground">The link stops working after {policy.sme.review_link_expiry_days.value} days.</p>
      </div>
      {result && !result.ok && (
        <p role="alert" className="text-[13px] text-gov-contradicts">
          {result.message}
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="outline" disabled={!reviewer || pending} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          Make review link
        </Button>
        {!reviewer && <span className="text-xs text-tertiary">Choose a reviewer first.</span>}
      </div>
    </form>
  );
}
