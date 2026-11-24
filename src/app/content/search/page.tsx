import { ArrowRight, Search } from "lucide-react";
import { Suspense } from "react";
import Link from "@/components/ui/link";
import { randomUUID } from "node:crypto";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { EmptyState } from "@/components/tsi/empty-state";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { TrustChip } from "@/components/library/detail/panels";
import { AskForm, ComposeAnswer } from "@/components/library/ask";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway";
import { askLibrary, estimatedAskCostUsd } from "@/lib/library/ask";
import { snippetText } from "@/lib/text/rich";
import { composeLibraryAnswer } from "./actions";
import { createEntry } from "../actions";
import { NewEntry } from "@/components/library/new-entry";
import { me } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Draft an answer · Library · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-065: docs/ui/IA.md `/content/search`. A question in the buyer's words finds the
 * library entries that answer it, read by Jev the way drafting reads them, not only the ones
 * that share its words. A written answer from them is one more click, with its cost first.
 * Not a Library tab. A search of the entries opens it with "Draft an answer
 * from these", Entries has a "Draft an answer" button beside Add (L-11), and with no question it says what it does and offers questions to start from.
 */
export default async function SearchAndAskPage({ searchParams }: PageProps<"/content/search">) {
  await showViewerTimes();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 1_000) : "";
  return (
    <PageFrame width="reading">
      <PageHeader title="Draft an answer from the library" />
      <AskForm initial={q} />
      {q ? (
        <>
          <p className="-mt-2 text-meta text-muted-foreground">
            <TextLink href={`/content?q=${encodeURIComponent(q)}`}>Entries with these words</TextLink>
          </p>
          <Suspense key={q} fallback={<p className="text-table text-muted-foreground">Reading the closest entries…</p>}>
            <Answers q={q} />
          </Suspense>
        </>
      ) : (
        <Card id="try-h" title="Questions buyers often ask">
          <ul className="flex flex-col divide-y divide-divider">
            {EXAMPLES.map((e) => (
              <li key={e}>
                <Link href={`/content/search?q=${encodeURIComponent(e)}`} className="group flex items-center justify-between gap-3 px-4 py-2.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2">
                  <span className="min-w-0 group-hover:underline">{e}</span>
                  <ArrowRight aria-hidden className="size-3.5 shrink-0 text-tertiary group-hover:text-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </PageFrame>
  );
}

/** Starting points for an empty page: common RFP questions, none naming a certification TSI doesn't hold. */
const EXAMPLES = [
  "How do you protect consumer data at rest and in transit?",
  "Describe your disaster recovery plan and how often you test it.",
  "How do you handle consumer complaints and disputes?",
  "What reporting will the client receive, and how often?",
];

async function Answers({ q }: { q: string }) {
  const db = getDb();
  const result = await askLibrary(db, gateway, q, `ask-${randomUUID()}`);
  if (!result.hits.length) {
    // DESIGN.md Empty states: one sentence and one act. A writer can start the entry; a viewer can browse.
    const canWrite = (await me()).role !== "viewer";
    return (
      <EmptyState icon={Search} hue="orchid"
        variant="panel"
        title="Nothing in the library answers this yet."
        action={canWrite ? <NewEntry create={createEntry} /> : <TextLink href="/content">Open the Library</TextLink>}
      />
    );
  }
  const perAnswer = await estimatedAskCostUsd(db, q, result.hits.map((h) => h.content_item_id));
  return (
    <div className="flex flex-col gap-card-gap">
      <Card
        id="closest-h"
        title="Closest entries"
        meta={result.ranked_by === "jev" ? `The ${result.hits.length} best of ${result.matched}, ranked by meaning` : "Ranked by shared words only: the meaning check could not run just now"}
      >
        <ol className="flex flex-col divide-y divide-divider">
          {result.hits.map((h, i) => (
            <li key={h.content_item_id} className="flex gap-3 px-4 py-3">
              <span className="w-4 shrink-0 text-meta text-tertiary tabular-nums">{i + 1}</span>
              <div className="flex min-w-0 flex-col gap-1">
                <Link href={`/content/${h.content_item_id}`} title={h.title} className="line-clamp-2 w-fit rounded-xs text-table font-semibold text-pretty outline-none hover:underline focus-visible:focus-ring">
                  {h.title}
                </Link>
                <p className="line-clamp-2 font-reading text-reading text-muted-foreground">{snippetText(h.snippet)}</p>
                <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                  <TrustChip status={h.trust_status} />
                  {h.relevance && <span>{h.relevance.charAt(0).toUpperCase() + h.relevance.slice(1)}</span>}
                  {h.found_only && <span className="text-tertiary">{h.found_only === "meaning" ? "Found by meaning" : "Found by related words"}</span>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </Card>
      <ComposeAnswer question={q} ids={result.hits.map((h) => h.content_item_id)} titles={result.hits.map((h) => h.title)} estimate={perAnswer} compose={composeLibraryAnswer} />
    </div>
  );
}
