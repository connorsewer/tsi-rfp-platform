"use client";

import { monthDayTime, monthDayYear } from "@/lib/format/date";
import { rovingKeys } from "@/components/tsi/roving";
import { clipAtWord } from "@/lib/text/clip";
import { Check, ExternalLink, PanelRight, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { RichBlocks } from "@/components/tsi/rich-text";
import { citedPassageFor, passageLeaf, useScrollToPassage } from "./cited-passage";
import { Tag } from "@/components/tsi/state-pill";
import { label } from "@/components/rfp/labels";
import type { Evidence, ItemEvidence, RunEvidence } from "@/lib/evidence/load";
import { CopyAnswerButton } from "@/components/library/copy-answer";
import { FactSteward } from "@/components/write/fact-steward";
import { usd } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";

const cache = new Map<string, Evidence>();
// Bumped by clearEvidenceCache so an open panel refetches after a write.
let generation = 0;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

function useEvidence(ev: string | null) {
  const gen = useSyncExternalStore(subscribe, () => generation, () => 0);
  const [state, setState] = useState<{ ev: string | null; gen: number; data: Evidence | null; error: string | null }>({ ev: null, gen: 0, data: null, error: null });
  // IX-06: Retry bumps this so the same ref fetches again.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!ev || cache.has(ev)) return;
    const ctrl = new AbortController();
    fetch(`/api/evidence?ev=${encodeURIComponent(ev)}`, { signal: ctrl.signal })
      .then((r) => {
        // A 400 carries a "missing" body the panel shows; a server failure is never cached as evidence.
        if (r.status >= 500) throw new Error(`evidence ${r.status}`);
        return r.json() as Promise<Evidence>;
      })
      .then((data) => {
        cache.set(ev, data);
        setState({ ev, gen, data, error: null });
      })
      .catch((e: unknown) => {
        if ((e as Error).name !== "AbortError") setState({ ev, gen, data: null, error: "The evidence didn't load." });
      });
    return () => ctrl.abort();
  }, [ev, gen, attempt]);
  const retry = () => {
    setState({ ev: null, gen: 0, data: null, error: null });
    setAttempt((n) => n + 1);
  };
  // A cached ref renders straight from the cache; only a miss waits on the fetch.
  const hit = ev ? cache.get(ev) : undefined;
  if (hit) return { data: hit, error: null, loading: false, retry };
  const current = state.ev === ev && state.gen === gen;
  return { data: current ? state.data : null, error: current ? state.error : null, loading: !!ev && !current, retry };
}

/** Called after a write so the panel doesn't show a stale trust status. */
export function clearEvidenceCache() {
  cache.clear();
  generation += 1;
  for (const fn of listeners) fn();
}

// One sentence, one act (DESIGN.md empty states): on an RFP the citations live in Answers;
// anywhere else the Library holds the sources a claim or citation points at.
function NothingCited() {
  const rfp = /^\/rfps\/([^/]+)/.exec(usePathname() ?? "")?.[1];
  const link = "rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring";
  return (
    <p className="p-4 text-body text-muted-foreground">
      {rfp ? (
        <>
          Nothing cited yet. Open{" "}
          <Link href={`/rfps/${rfp}/drafting`} className={link}>
            Answers
          </Link>{" "}
          to press a citation&rsquo;s number.
        </>
      ) : (
        <>
          Nothing cited yet. Open the{" "}
          <Link href="/content" className={link}>
            Library
          </Link>{" "}
          to see an entry&rsquo;s sources.
        </>
      )}
    </p>
  );
}

export function EvidencePanel({ ev, onClose, onSelect }: { ev: string | null; onClose: () => void; onSelect: (ev: string) => void }) {
  const { data, error, loading, retry } = useEvidence(ev);
  const title = data?.kind === "item" && !data.answer ? "Preview" : "Evidence";
  return (
    <aside aria-label="Evidence" className="flex h-full min-w-0 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <PanelRight aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="text-table font-semibold">{title}</h2>
        <KbdHint className="ml-auto">⌘\</KbdHint>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the evidence panel"
          className="inline-grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!ev && <NothingCited />}
        <div role="status">
          {loading && (
            <p className="flex items-center gap-2 p-4 text-meta text-activity">
              <Spinner className="size-4" /> Loading evidence
            </p>
          )}
          {error && (
            <FormError quiet className="p-4 text-body">
              {error}{" "}
              <button type="button" onClick={retry} className="rounded-sm text-link hover:underline focus-visible:focus-ring">
                Retry
              </button>
            </FormError>
          )}
        </div>
        {data && <EvidenceBody data={data} onSelect={onSelect} />}
      </div>
    </aside>
  );
}

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 text-table">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const date = (iso: string | null) => (iso ? monthDayYear(iso) : null);
const lobText = (lob: string[]) => (lob.length === 0 ? "Not tagged" : lob.length > 3 ? "All LOBs" : lob.map(label).join(", "));
const list = (ns: number[]) => (ns.length <= 1 ? ns.join("") : `${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`);

function EvidenceBody({ data, onSelect }: { data: Evidence; onSelect: (ev: string) => void }) {
  const zone = useZone();
  switch (data.kind) {
    case "missing":
      return <p className="p-4 text-body text-muted-foreground">{data.message}</p>;
    case "item":
      return data.answer ? <ItemInAnswer data={data} onSelect={onSelect} /> : <ItemCard data={data} />;
    case "chunk":
      return (
        <div className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Tag>Package text</Tag>
            <span className="font-mono text-meta text-muted-foreground">{data.locator}</span>
          </div>
          <p className="text-body font-semibold break-words">{data.file_name}</p>
          {data.evidence_text && (
            <blockquote className="border-l-2 border-activity pl-3 text-table text-foreground">&ldquo;{data.evidence_text}&rdquo;</blockquote>
          )}
          {data.chunks.length === 0 && <p className="text-body text-muted-foreground">No extracted text sits at this locator. Open the file in Files to check it.</p>}
          <ol className="flex flex-col gap-2">
            {data.chunks.map((c) => (
              <li key={c.chunk_id} className={cn("rounded-sm border p-3 text-table leading-5", c.match ? "border-activity bg-surface-selected" : "border-border text-muted-foreground")}>
                <p className="mb-1 font-mono text-label-xs text-muted-foreground">{c.locator_value}</p>
                <p className="whitespace-pre-wrap">{c.text.length > 1800 ? `${clipAtWord(c.text, 1800)}…` : c.text}</p>
              </li>
            ))}
          </ol>
        </div>
      );
    case "fact":
      return (
        <div className="flex flex-col gap-3 p-4">
          <Tag>Facts registry</Tag>
          <p className="text-body font-semibold">{data.fact.label}</p>
          <p className="text-figure leading-7 font-semibold tabular-nums">{data.fact.value_text}{data.fact.unit && !data.fact.value_text.toLowerCase().includes(data.fact.unit.toLowerCase()) ? <span className="ml-1 text-body font-normal text-muted-foreground">{data.fact.unit}</span> : null}</p>
          <Facts rows={[["Source", data.fact.source === "app" ? "Added in the app" : data.source_label[0].toUpperCase() + data.source_label.slice(1)], ["Proof", data.proof], ["As of", date(data.fact.as_of) ?? "Not dated"], ["Id", <span key="id" className="font-mono text-meta">{data.fact.fact_id}</span>]]} />
          {data.fact.note && <p className="text-table text-muted-foreground">{data.fact.note}</p>}
          {data.supersedes && (
            <p className="text-table">
              Replaces the registry row, which says <Link href={`?ev=fact:${data.supersedes.fact_id}`} scroll={false} className="text-link underline underline-offset-2 outline-none focus-visible:focus-ring rounded-xs">{data.supersedes.value_text}</Link>. The number check reads this value until sign-off settles it.
            </p>
          )}
          {data.superseded_by && (
            <p className="text-table">
              Replaced by <Link href={`?ev=fact:${data.superseded_by.fact_id}`} scroll={false} className="text-link underline underline-offset-2 outline-none focus-visible:focus-ring rounded-xs">{data.superseded_by.value_text}</Link>. An answer that uses this value comes back red.
            </p>
          )}
          {!data.superseded_by && data.steward && <FactSteward data={data} />}
        </div>
      );
    case "run":
      return <RunCard data={data} />;
    case "event": {
      const meta = Object.entries(data.event.metadata ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0));
      return (
        <div className="flex flex-col gap-3 p-4">
          <Tag>Event {data.event.sequence}</Tag>
          <p className="text-body font-semibold" title={data.event.event_type}>
            {data.label}
          </p>
          <Facts
            rows={[
              ["Actor", data.event.actor_type === "user" ? data.actor : <span key="a" className="font-mono text-meta">{data.actor}</span>],
              ["When", new Date(data.event.event_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "long", timeZone: zone })],
              ...(data.event.previous_state || data.event.new_state ? ([["State", `${data.event.previous_state ? label(data.event.previous_state) : "None"} → ${label(data.event.new_state)}`]] as Array<[string, React.ReactNode]>) : []),
              ["Type", <span key="t" className="font-mono text-meta">{data.event.event_type}</span>],
            ]}
          />
          {data.event.reason && <p className="text-table text-pretty whitespace-pre-wrap">{data.event.reason}</p>}
          {meta.length > 0 && (
            <details className="border-t border-border pt-3 text-meta">
              <summary className="cursor-default rounded-xs text-muted-foreground hover:text-foreground focus-visible:focus-ring">Details</summary>
              <dl className="mt-2 flex flex-col gap-1">
                {meta.map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
                    <dt className="text-muted-foreground">{label(k)}</dt>
                    <dd className="font-mono break-words">{typeof v === "string" && /^[a-z]+(_[a-z]+)*$/.test(v) ? label(v) : typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          <div className="flex flex-wrap gap-3 text-table">
            {data.home && (
              <Link href={data.home.href} className="text-link underline underline-offset-2 outline-none focus-visible:focus-ring rounded-xs">
                Open in {data.home.stage}
              </Link>
            )}
            {data.run_id && (
              <Link href={`?ev=run:${data.run_id}`} scroll={false} className="text-link underline underline-offset-2 outline-none focus-visible:focus-ring rounded-xs">
                Open the AI run
              </Link>
            )}
          </div>
        </div>
      );
    }
  }
}

function RunFacts({ run }: { run: NonNullable<ItemEvidence["answer"]>["run"] }) {
  const zone = useZone();
  if (!run) return <p className="text-body text-muted-foreground">No AI run recorded for this version.</p>;
  return (
    <Facts
      rows={[
        ["Task", `${run.task_id} v${run.task_version}`],
        ["Model", `${label(run.provider)} ${run.model_id}`],
        ["Tier", label(run.tier)],
        ["Tokens", <span key="t" className="tabular-nums">{run.input_tokens.toLocaleString()} in · {run.output_tokens.toLocaleString()} out</span>],
        ["Cost", run.cost_usd === null ? "Not priced" : <span key="c" className="tabular-nums">{usd(run.cost_usd, 4)}</span>],
        ["Time", <span key="l" className="tabular-nums">{(run.latency_ms / 1000).toFixed(1)} s</span>],
        ["Status", label(run.status)],
        ["When", new Date(run.generated_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "long", timeZone: zone })],
        ["Prompt", <PromptRef key="p" hash={run.prompt_hash} />],
      ]}
    />
  );
}

const noSubscribe = () => () => {};
/** The page's role (set on <body> when sign-in is on); with sign-in off everyone is the super admin. */
const bodyRole = () => document.body.dataset.role ?? "super_admin";

/** G-27b. The prompt's hash, and for a super admin a link to the prompt as it was sent. */
function PromptRef({ hash }: { hash: string }) {
  const role = useSyncExternalStore(noSubscribe, bodyRole, () => null);
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <span className="font-mono text-meta break-all">{hash.slice(0, 16)}</span>
      {role === "super_admin" && (
        <a href={`/api/prompts/${hash}`} target="_blank" rel="noopener" className={TEXT_LINK}>
          Show prompt
        </a>
      )}
    </span>
  );
}

const TEXT_LINK = "rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring";

/** AI plan phase 2. One run from Activity: what ran, on what, how it ended, and what people did with it after. */
function RunCard({ data }: { data: RunEvidence }) {
  const zone = useZone();
  const { detail: d, run } = data;
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-1.5">
        <Tag>AI run</Tag>
        <p className="text-body font-semibold">{d.name}</p>
        <p className="text-table text-pretty">{d.outcome}</p>
      </div>
      <Facts
        rows={[
          ...(d.on.length
            ? ([
                [
                  "On",
                  <span key="on" className="flex flex-col gap-0.5">
                    {d.on.map((s) => (
                      <Link key={s.label} href={s.href} className={cn(TEXT_LINK, "w-fit")}>
                        {s.label}
                      </Link>
                    ))}
                  </span>,
                ],
              ] as Array<[string, React.ReactNode]>)
            : []),
          ["Tier", d.tier],
          ["Cost", run.cost_usd === null ? "Not priced" : <span key="c" className="tabular-nums">{usd(run.cost_usd, 4)}</span>],
          ["Time", <span key="l" className="tabular-nums">{(run.latency_ms / 1000).toFixed(1)} s</span>],
          ["When", monthDayTime(run.generated_at, zone)],
        ]}
      />
      {d.on.length > 0 && (
        <section className="flex flex-col gap-1.5 border-t border-border pt-3">
          <h3 className="text-table text-muted-foreground">What people did after</h3>
          {d.after.length === 0 ? (
            <p className="text-table">Nothing yet.</p>
          ) : (
            <ol className="flex flex-col gap-1 text-table">
              {d.after.map((a, i) => (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
                  <span className="min-w-0 truncate">
                    {a.what} <span className="text-muted-foreground">· {a.who}</span>
                  </span>
                  <span className="text-muted-foreground tabular-nums">{monthDayTime(a.at, zone)}</span>
                </li>
              ))}
              {d.after_more > 0 && <li className="text-muted-foreground">and {d.after_more} more</li>}
            </ol>
          )}
        </section>
      )}
      <details className="border-t border-border pt-3 text-table">
        <summary className="w-fit cursor-default rounded-xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">Run record</summary>
        <div className="mt-2">
          <Facts
            rows={[
              ["Task", `${run.task_id} v${run.task_version}`],
              ["Model", `${label(run.provider)} ${run.model_id}`],
              ["Tokens", <span key="t" className="tabular-nums">{run.input_tokens.toLocaleString()} in · {run.output_tokens.toLocaleString()} out</span>],
              ["Prompt", <PromptRef key="p" hash={run.prompt_hash} />],
              ["Run", <span key="r" className="font-mono text-meta break-all">{run.ai_run_id}</span>],
            ]}
          />
        </div>
      </details>
      {d.events_href && (
        <Link href={d.events_href} className={cn(TEXT_LINK, "w-fit text-table")}>
          Show this run&apos;s events
        </Link>
      )}
    </div>
  );
}

function TrustChipFor({ status }: { status: string }) {
  const e = encode("trust", status);
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} />;
}

function ItemCard({ data }: { data: ItemEvidence }) {
  const i = data.item;
  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-3 p-4">
        <div>
          <TrustChipFor status={i.trust_status} />
        </div>
        <p className="text-title-sm font-semibold break-words">{i.title}</p>
        <Facts
          rows={[
            ["Type", label(i.content_type)],
            ["LOB", lobText(i.line_of_business_tags)],
            ["Topic", i.domain_tags.length ? i.domain_tags.map(label).join(", ") : "No topic"],
            ["Owner", i.owner_name ?? "No owner yet"],
            ["Used", i.usage_count ? `${i.usage_count} times${i.last_used_at ? ` · last ${date(i.last_used_at)}` : ""}` : "Not used yet"],
            ["Reviewed", date(i.last_reviewed_at) ?? "Never"],
            ["Origin", label(i.origin)],
            ["Length", `${i.length.toLocaleString()} characters`],
          ]}
        />
      </div>
      <div className="border-t border-border p-4">
        <div className="reading text-body leading-6">
          <RichBlocks text={i.length > i.body.length ? `${i.body}…` : i.body} blockClassName="mb-3 last:mb-0" />
        </div>
      </div>
      <div className="sticky bottom-0 mt-auto flex gap-2 border-t border-border bg-surface p-3">
        <Link href={`/content/${i.content_item_id}`} className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-primary px-2.5 text-table font-medium text-primary-foreground hover:bg-ink-hover focus-visible:focus-ring">
          Open item <KbdHint onDark>↵</KbdHint>
        </Link>
        {i.length <= i.body.length && <CopyAnswerButton body={i.body} trustStatus={i.trust_status} conditions={i.conditions} />}
      </div>
    </div>
  );
}

const TABS = ["Source", "Sources seen", "Registry", "Run"] as const;

function ItemInAnswer({ data, onSelect }: { data: ItemEvidence; onSelect: (ev: string) => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Source");
  const id = useId();
  const a = data.answer!;
  const i = data.item;
  const cited = a.snapshot?.filter((s) => s.cited).length ?? 0;
  const passage = citedPassageFor(i.content_item_id);
  const bodyRef = useScrollToPassage(`${i.content_item_id}:${passage ?? ""}`);
  return (
    <div className="flex min-h-full flex-col">
      <div role="tablist" aria-label="Evidence views" onKeyDown={(e) => rovingKeys(e)} className="flex gap-1 border-b border-border px-3">
        {TABS.map((t) => (
          <button
            key={t}
            id={`${id}-${t}`}
            role="tab"
            type="button"
            aria-selected={tab === t}
            aria-controls={`${id}-panel`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            className={cn(
              "-mb-px flex h-9 items-center gap-1 border-b-2 px-2 text-table font-medium whitespace-nowrap outline-none focus-visible:focus-ring focus-visible:-outline-offset-2",
              tab === t ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t}
            {t === "Source" && a.rank !== null && <span className="text-meta font-normal text-tertiary">[{a.rank}]</span>}
            {t === "Sources seen" && a.snapshot && <span className="text-meta font-normal text-tertiary tabular-nums">{a.snapshot.length}</span>}
            {t === "Registry" && a.facts.length > 0 && <span className="text-meta font-normal text-tertiary tabular-nums">{a.facts.length}</span>}
          </button>
        ))}
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} className="flex flex-1 flex-col">
        {tab === "Source" && (
          <>
            <div className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <TrustChipFor status={i.trust_status} />
                <Tag>{i.origin === "sme_reply" ? "Expert reply, not in the library yet" : "Library entry"}</Tag>
                {i.restricted && <Tag>Restricted</Tag>}
              </div>
              <p className="text-title-sm font-semibold break-words">{i.title}</p>
              <Facts
                rows={[
                  ["Cited by", a.cited_by_claims.length ? `Claim${a.cited_by_claims.length > 1 ? "s" : ""} ${list(a.cited_by_claims)}` : "No claim cites it"],
                  ...(i.origin === "sme_reply"
                    ? ([["Expert", i.owner_name ?? "Not named"]] as Array<[string, string]>)
                    : ([
                        ["LOB", lobText(i.line_of_business_tags)],
                        ["Owner", i.owner_name ?? "No owner yet"],
                        ["Used", i.usage_count ? `${i.usage_count} times before this RFP` : "Not used before"],
                      ] as Array<[string, string]>)),
                  ["Read when drafting", a.frozen_hash ? "Yes, this version" : "No"],
                  ...(i.restricted ? ([["Restricted", `Yes, ${i.restricted}`]] as Array<[string, string]>) : []),
                ]}
              />
            </div>
            <div className="border-t border-border p-4">
              <div ref={bodyRef} className="text-body leading-6">
                <RichBlocks text={i.length > i.body.length ? `${i.body}…` : i.body} leaf={passageLeaf(passage)} blockClassName="mb-3 last:mb-0" />
              </div>
            </div>
            {a.snapshot && (
              <div className="border-t border-border p-4">
                <p className="mb-2 text-table">
                  <b className="font-semibold">Sources the draft saw</b> <span className="text-muted-foreground">{a.snapshot.length} sources, {cited} cited</span>
                </p>
                <FrozenList data={data} onSelect={onSelect} limit={6} />
              </div>
            )}
          </>
        )}
        {tab === "Sources seen" &&
          (a.snapshot ? (
            <div className="p-4">
              <p className="mb-2 text-table text-muted-foreground">
                The drafter saw these {a.snapshot.length} sources and nothing else. {cited} are cited.
              </p>
              <FrozenList data={data} onSelect={onSelect} />
            </div>
          ) : (
            <p className="p-4 text-body text-muted-foreground">Not recorded for this version.</p>
          ))}
        {tab === "Registry" && (
          <div className="flex flex-col gap-3 p-4">
            {a.facts.length === 0 && <p className="text-body text-muted-foreground">No number in this answer was matched to the registry.</p>}
            {a.facts.map((f) => (
              <div key={f.fact_id} className="rounded-md border border-border p-3">
                <p className="text-table font-semibold">{f.label}</p>
                <p className="mt-1 text-title font-semibold tabular-nums">{f.value_text}</p>
                <p className="mt-1 text-meta text-muted-foreground">
                  {label(f.source)} · {label(f.governance)}
                  {f.as_of ? ` · as of ${date(f.as_of)}` : ""}
                </p>
                {f.note && <p className="mt-2 text-table text-muted-foreground">{f.note}</p>}
              </div>
            ))}
          </div>
        )}
        {tab === "Run" && (
          <div className="p-4">
            <RunFacts run={a.run} />
          </div>
        )}
        {i.origin !== "sme_reply" && (
        <div className="sticky bottom-0 mt-auto flex flex-wrap items-center gap-2 border-t border-border bg-surface p-3">
          <Link href={`/content/${i.content_item_id}`} className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border-strong bg-surface px-2.5 text-table font-medium hover:bg-surface-hover focus-visible:focus-ring">
            <ExternalLink aria-hidden className="size-4" /> Open in library
          </Link>
        </div>
        )}
      </div>
    </div>
  );
}

function FrozenList({ data, onSelect, limit }: { data: ItemEvidence; onSelect: (ev: string) => void; limit?: number }) {
  const a = data.answer!;
  const rows = limit ? a.snapshot!.slice(0, limit) : a.snapshot!;
  return (
    <ol className="flex flex-col">
      {rows.map((s) => {
        const selected = s.content_item_id === data.item.content_item_id;
        return (
          <li key={s.content_item_id}>
            <button
              type="button"
              onClick={() => onSelect(`item:${s.content_item_id}:${a.response_item_id}`)}
              aria-current={selected ? "true" : undefined}
              // Lit while a citation of this source in this answer is pointed at (CitationRef).
              data-source-row={s.content_item_id}
              data-source-answer={a.response_item_id}
              className={cn(
                "flex h-8 w-full items-center gap-3 rounded-sm px-2 text-left text-table hover:bg-surface-hover focus-visible:focus-ring data-lit:bg-selection",
                selected && "bg-surface-selected",
              )}
            >
              <span className="w-5 shrink-0 text-right text-meta text-muted-foreground tabular-nums">{s.rank}</span>
              <span className="min-w-0 flex-1 truncate" title={s.title}>{s.title}</span>
              {s.cited ? <Check aria-label="cited" className="size-3.5 shrink-0" /> : <span className="sr-only">not cited</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
