"use client";

import { useRouter } from "next/navigation";
import { Fragment, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { focusMissing } from "@/components/tsi/submit-button";
import { useCanWrite, WhoCan } from "@/components/shell/who-can";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { TextLink } from "@/components/tsi/text-link";
import type { CompareSide, Comparison, PairAct } from "@/lib/library/compare";
import { countGrouped } from "@/lib/format/count";
import { shortDate } from "./labels";

type Resolve = (input: { act: PairAct; merged_text?: string; base_version?: number }) => Promise<{ ok: boolean; message: string }>;

/**
 * D-072 (audit L-04). Two entries side by side with the words only one of them has marked,
 * and the four ways to settle them. The entry the page was opened from is "this entry".
 */
export function CompareView({ c, resolve }: { c: Comparison; resolve: Resolve }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState(c.a.raw);
  const [tried, setTried] = useState(false);

  // Which act is running, so its button alone shows the Spinner.
  const [running, setRunning] = useState<PairAct | null>(null);
  const on = (a: PairAct) => pending && running === a;
  const act = (a: PairAct, extra: { merged_text?: string; base_version?: number } = {}) => {
    setRunning(a);
    start(async () => {
      const r = await resolve({ act: a, ...extra });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast(r.message);
      router.push(`/content/${a === "keep_b" ? c.b.id : c.a.id}`);
    });
  };

  // Design C1: a viewer compares; keeping or merging is a writer's.
  const canWrite = useCanWrite();
  const open = !c.retired && canWrite;
  // LI-16: when most words differ, marking the differences marks nearly everything and says
  // nothing. Then mark the words the two share instead, and say which it is.
  const shared = mostlyDifferent(c.a) || mostlyDifferent(c.b);
  return (
    <div className="flex flex-col gap-4">
      {!c.too_long && (
        <p className="-mt-1 text-meta text-muted-foreground">
          <span className={MARK}>Underlined</span>: {shared ? "the words both answers share. Most of the wording differs." : "words only that answer has."}
        </p>
      )}
      <div className="grid gap-4 @2xl:grid-cols-2">
        <Side side={c.a} caption="This entry" shared={shared} keep={open && !merging ? () => act("keep_a") : undefined} locked={pending} pending={on("keep_a")} />
        <Side side={c.b} caption="The other entry" shared={shared} keep={open && !merging ? () => act("keep_b") : undefined} locked={pending} pending={on("keep_b")} />
      </div>
      {open && !merging && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="outline" size="sm" disabled={pending && !on("keep_both")} pending={on("keep_both")} onClick={() => act("keep_both")}>
            Keep both
          </Button>
          <Button variant="outline" size="sm" disabled={pending} onClick={() => setMerging(true)}>
            Write a merged version
          </Button>
          <p className="min-w-0 flex-1 text-meta text-pretty text-muted-foreground">
            Keeping one retires the other as replaced by it. Keeping both stops the cleanup pass pairing them. Nothing is deleted.
          </p>
        </div>
      )}
      {!c.retired && !canWrite && <WhoCan action="app/content/[id]/actions.ts resolvePairAction" act="keep one, keep both or merge them" />}
      {merging && (
        <section aria-labelledby="merge-h" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
          <h2 id="merge-h" className="text-table font-semibold">
            Merged answer
          </h2>
          <p className="text-meta text-pretty text-muted-foreground">
            Starts from this entry&apos;s words. Saving writes version {c.a.version + 1} of this entry
            {["approved_trusted", "approved_with_conditions"].includes(c.a.trust_status) ? ", which goes back to review since the approval covered the old words," : ""} and retires the other as replaced by it.
          </p>
          <RichTextEditor ariaLabelledBy="merge-h" autoFocus value={merged} onChange={setMerged} contentClassName="min-h-48" />
          <div className="flex items-center gap-2">
            {/* Rule 9: live while empty; a press says what's missing. */}
            <Button
              size="sm"
              pending={pending}
              onClick={(e) => {
                if (merged.trim()) return act("merge", { merged_text: merged, base_version: c.a.version });
                setTried(true);
                const section = e.currentTarget.closest("section");
                if (section) focusMissing(section);
              }}
            >
              Save merged answer
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setMerging(false);
                setMerged(c.a.raw);
              }}
            >
              Cancel
            </Button>
            {tried && !merged.trim() && (
              <FormError inline className="text-meta">
                Write the merged answer first.
              </FormError>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/** A neutral mark: approval green read as "these words are approved" (LI-16). */
const MARK = "bg-transparent text-inherit underline decoration-tertiary decoration-1 underline-offset-4";

function mostlyDifferent(s: CompareSide): boolean {
  const total = s.segments.reduce((n, g) => n + g.text.trim().length, 0);
  const changed = s.segments.reduce((n, g) => n + (g.changed ? g.text.trim().length : 0), 0);
  return total > 0 && changed / total > 0.6;
}

function Side({ side: s, caption, shared, keep, locked, pending }: { side: CompareSide; caption: string; shared: boolean; keep?: () => void; locked: boolean; pending: boolean }) {
  const chip = encode("trust", s.trust_status);
  const facts = [`Version ${s.version}`, s.usage_count ? `used ${countGrouped(s.usage_count, "time")}` : null, s.updated ? `updated ${shortDate(s.updated)}` : null].filter(Boolean).join(" · ");
  return (
    <section aria-label={caption} className="flex min-w-0 flex-col rounded-md border border-border bg-surface">
      <div className="flex flex-col gap-1.5 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
          <span>{caption}</span>
          <GovernanceChip family={chip.family} label={chip.label} icon={chip.icon} />
          <span className="tabular-nums">{facts}</span>
        </div>
        <h2 className="text-table font-semibold text-pretty">
          <TextLink href={`/content/${s.id}`} className="text-foreground">
            {s.title}
          </TextLink>
        </h2>
      </div>
      <p className="flex-1 px-4 py-3 font-reading text-reading break-words whitespace-pre-wrap">
        {s.segments.map((g, i) =>
          g.changed !== shared && g.text.trim() ? (
            // The spaces around a run stay outside the underline.
            <Fragment key={i}>
              {/^\s*/.exec(g.text)![0]}
              <mark className={MARK}>{g.text.trim()}</mark>
              {/\s*$/.exec(g.text)![0]}
            </Fragment>
          ) : (
            <span key={i}>{g.text}</span>
          ),
        )}
      </p>
      {keep && (
        <div className="border-t border-border px-4 py-2.5">
          <Button size="sm" variant="outline" disabled={locked && !pending} pending={pending} onClick={keep}>
            Keep this one
          </Button>
        </div>
      )}
    </section>
  );
}
