"use client";

import { useState, useTransition } from "react";
import Form from "next/form";
import Link from "next/link";
import { Copy, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { RichInline } from "@/components/tsi/rich-text";
import { mapCitationMarkers } from "@/components/write/citations";
import type { ComposedAnswer } from "@/lib/library/ask";

/** Audit A-01. The question box. A plain GET, so a search has a link and Back works. */
export function AskForm({ initial }: { initial: string }) {
  return (
    <Form action="/content/search" className="flex gap-2" role="search">
      <Input
        name="q"
        defaultValue={initial}
        autoFocus={!initial}
        aria-label="Question"
        placeholder="Ask in the buyer's words, e.g. How do you protect consumer data at rest?"
        className="flex-1"
      />
      <Button type="submit">
        <Search aria-hidden />
        Ask
      </Button>
    </Form>
  );
}

const usd = (n: number) => `$${n < 0.01 ? n.toFixed(3) : n.toFixed(2)}`;

/** Citation markers read as the entries' places in the list; the copy leaves them out. */
function withoutMarkers(text: string) {
  return mapCitationMarkers(text, null)
    .filter((s) => s.kind === "text")
    .map((s) => (s.kind === "text" ? s.text : ""))
    .join("")
    .replace(/[ \t]+([.,;:])/g, "$1");
}

export function ComposeAnswer({
  question,
  ids,
  titles,
  estimate,
  compose,
}: {
  question: string;
  ids: string[];
  titles: string[];
  estimate: number | null;
  compose: (question: string, ids: string[]) => Promise<{ ok: true; answer: ComposedAnswer } | { ok: false; message: string }>;
}) {
  const [answer, setAnswer] = useState<ComposedAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      setProblem(null);
      const r = await compose(question, ids);
      if (r.ok) setAnswer(r.answer);
      else setProblem(r.message);
    });

  if (!answer) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={run} disabled={pending}>
          {pending ? "Writing from these entries…" : "Write a suggested answer"}
        </Button>
        <span className="text-meta text-muted-foreground">
          {estimate !== null ? `About ${usd(estimate)}. ` : ""}Written from these {ids.length} entries only, and not saved.
        </span>
        {problem && (
          <p role="alert" className="w-full text-table text-destructive">
            {problem}
          </p>
        )}
      </div>
    );
  }

  const rank = new Map(answer.sources.map((s) => [s.content_item_id, s.rank]));
  const segments = mapCitationMarkers(answer.text, answer.sources);
  return (
    <section aria-label="Suggested answer" className="flex flex-col gap-2 rounded-md border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GovernanceChip family="unverified" label="Suggested" icon="circle-dashed" />
          <span className="text-meta text-muted-foreground">Not checked against the sources. Cost {usd(answer.cost_usd)}.</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(withoutMarkers(answer.text)).then(() => toast("Copied, without the citation numbers."));
          }}
        >
          <Copy aria-hidden />
          Copy
        </Button>
      </div>
      <p className="text-body whitespace-pre-line">
        {segments.map((s, i) =>
          s.kind === "text" ? (
            <RichInline key={i} text={s.text} />
          ) : (
            <span key={i} className="mx-0.5 inline-flex gap-0.5 align-baseline">
              {s.targets.map((t) =>
                rank.has(t.content_item_id) ? (
                  <Link
                    key={t.content_item_id}
                    href={`/content/${t.content_item_id}`}
                    title={titles[rank.get(t.content_item_id)! - 1]}
                    className="rounded-sm bg-muted px-1 text-meta text-muted-foreground tabular-nums hover:text-foreground"
                  >
                    {rank.get(t.content_item_id)}
                  </Link>
                ) : null,
              )}
            </span>
          ),
        )}
      </p>
      {answer.open_questions.length > 0 && (
        <div className="text-table text-muted-foreground">
          <p>The entries don&rsquo;t say:</p>
          <ul className="list-disc pl-4">
            {answer.open_questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
