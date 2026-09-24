"use client";

import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Diff } from "@/components/export/changes-review";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode, encodeFlag } from "@/components/tsi/governance-map";
import { flagWords } from "./before-approve";
import { Button } from "@/components/ui/button";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { RichBlocks } from "@/components/tsi/rich-text";
import type { InboxCandidate } from "@/lib/library/inbox";

type Decide = (input: { candidate_id: string; as: "new" | "update" | "dismiss"; text?: string; title?: string }) => Promise<{ ok: boolean; message: string; id?: string }>;

function TrustChip({ status }: { status: string }) {
  const e = encode("trust", status);
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} />;
}

const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null);

function Candidate({ c, decide }: { c: InboxCandidate; decide: Decide }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(c.question);
  const [text, setText] = useState(c.text);
  // Once editing, the words are checked again when they're added; before that, the flags hold.
  const held = c.flags.length > 0 && !editing;

  const act = (as: "new" | "update" | "dismiss") => {
    setBusy(as);
    start(async () => {
      const edited = editing ? { text, title: as === "new" ? title : undefined } : {};
      const r = await decide({ candidate_id: c.id, as, ...edited });
      if (r.ok) toast(r.message, r.id ? { action: { label: "Open", onClick: () => router.push(`/content/${r.id}`) } } : undefined);
      else toast.error(r.message);
      setBusy(null);
      router.refresh();
    });
  };

  const from =
    c.source === "approved_answer"
      ? `Approved${c.by ? ` by ${c.by}` : ""}${c.at ? ` ${shortDate(c.at)}` : ""}`
      : `Answered by ${c.by ?? "an SME"}${c.at ? ` ${shortDate(c.at)}` : ""}`;
  const where = c.requirement_id ? `/rfps/${c.rfp_id}/drafting?requirement=${c.requirement_id}` : `/rfps/${c.rfp_id}`;

  return (
    <li className="flex flex-col gap-2 border-t border-border py-4 first:border-t-0">
      <div className="flex flex-col gap-0.5">
        <p className="text-table font-semibold text-pretty">{c.question}</p>
        <p className="text-meta text-muted-foreground">
          {from} ·{" "}
          <Link href={where} className="hover:underline">
            {c.label ? `${c.label}, ` : ""}
            {c.rfp_name}
          </Link>
        </p>
      </div>

      {c.kind === "revise" && c.match && !editing && (
        <div className="flex flex-col gap-1 rounded-sm bg-surface-hover px-3 py-2 text-meta text-muted-foreground">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Close to a library entry, version {c.match.version}</span>
            <TrustChip status={c.match.trust_status} />
          </p>
          <Link href={`/content/${c.match.content_item_id}`} className="line-clamp-2 font-medium text-pretty text-foreground hover:underline">
            {c.match.title}
          </Link>
          <p>Below, its words with this answer&rsquo;s changes marked.</p>
        </div>
      )}

      {editing ? (
        <div className="flex flex-col gap-2">
          {c.kind === "create" && (
            <input
              aria-label="Question or heading"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-control rounded-sm border border-border-strong bg-surface px-2 text-table focus-visible:focus-ring"
            />
          )}
          <RichTextEditor ariaLabel="Answer" value={text} onChange={setText} contentClassName="min-h-40" />
        </div>
      ) : c.parts ? (
        <Diff parts={c.parts} />
      ) : (
        <div className="text-reading text-pretty">
          <RichBlocks text={c.text} blockClassName="mb-3 last:mb-0" />
        </div>
      )}

      {c.flags.length > 0 && (
        <div className="flex flex-col gap-1.5 text-table">
          <p>
            Approved over {c.flags.length === 1 ? "a flag" : `${c.flags.length} flags`}. Take {c.flags.length === 1 ? "it" : "them"} out{editing ? "" : " with Edit"} before this goes into the library:
          </p>
          <ul className="flex flex-col gap-1.5">
            {c.flags.map((f, i) => {
              const e = encodeFlag(f);
              return (
                <li key={i} className="flex items-start gap-2">
                  <GovernanceChip family={e.family} label={e.label} icon={e.icon} className="mt-px shrink-0" />
                  <span className="min-w-0 text-pretty">{flagWords(f.detail)}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {c.names_client && (
        <p className="text-table text-gov-unverified">
          Names {c.names_client}. Take the client out{editing ? "" : " with Edit"} if the library should reuse it.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {/* L-08: the library refuses a flagged claim, so while one holds the first act is the edit. */}
        {held ? (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setEditing(true)}>
            Edit to add
          </Button>
        ) : c.kind === "revise" && c.match ? (
          <>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => act("update")}>
              Update the entry
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => act("new")}>
              Add as new
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => act("new")}>
            Add to library
          </Button>
        )}
        {!editing && !held && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => act("dismiss")}>
          Dismiss
        </Button>
        {busy && <LoaderCircle aria-hidden className="size-3.5 animate-spin text-muted-foreground" />}
      </div>
    </li>
  );
}

/** Approved answers and SME answers offered to the library, each decided on its own (D-028). */
export function InboxReview({ candidates, decide }: { candidates: InboxCandidate[]; decide: Decide }) {
  const groups = [
    { key: "approved_answer", title: "Approved answers", items: candidates.filter((c) => c.source === "approved_answer") },
    { key: "sme_answer", title: "SME answers", items: candidates.filter((c) => c.source === "sme_answer") },
  ].filter((g) => g.items.length);
  return (
    <div className="flex flex-col gap-5">
      {groups.map((g) => (
        <section key={g.key} className="flex flex-col gap-2">
          <h2 className="text-table font-semibold">
            {g.title} <span className="font-normal text-muted-foreground">{g.items.length}</span>
          </h2>
          <ul className="rounded-md border border-border bg-surface px-4">
            {g.items.map((c) => (
              <Candidate key={c.id} c={c} decide={decide} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
