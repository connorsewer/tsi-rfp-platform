import { FlagReview } from "@/components/ask/flag-review";
import { EmptyCard } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { Flag } from "lucide-react";
import { toolCount } from "@/components/ask/trace-table";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { matchRoute } from "@/lib/ask/view";
import { VIEWS } from "@/lib/ask/views";
import { flaggedTurns, type FlaggedTurn } from "@/lib/ask/turn-flags";
import { getDb } from "@/lib/domain/db";
import { monthDayTime } from "@/lib/format/date";
import { rfpShortName } from "@/lib/rfp/short-name";
import { superAdmin } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { labelFlagAction } from "./actions";

export const metadata = { title: "Flagged answers · Settings · Signet" };
export const dynamic = "force-dynamic";

const LABEL_WORDS = { miss: "Real miss", fine: "Fine" } as const;

function whereOf(t: FlaggedTurn): string {
  const page = t.path ? (VIEWS.find((v) => matchRoute(v.route, t.path!))?.title ?? t.path) : null;
  if (!t.rfp) return page ?? "Across RFPs";
  return [rfpShortName(t.rfp), page && page !== t.rfp.rfp_name ? page : null].filter(Boolean).join(" · ");
}

function Flagged({ t }: { t: FlaggedTurn }) {
  return (
    <Card
      title={t.person}
      lead={<span className="text-meta font-normal text-muted-foreground">{whereOf(t)}</span>}
      meta={t.label ? LABEL_WORDS[t.label] : monthDayTime(t.flagged_at)}
    >
      <div className="flex flex-col gap-4 px-4 py-3">
        <section aria-label="The question" className="flex flex-col gap-1">
          <h3 className="text-meta text-muted-foreground">They asked</h3>
          <p className="text-body font-semibold text-pretty whitespace-pre-wrap">{t.question}</p>
        </section>
        {t.note && (
          <section aria-label="What was wrong" className="flex flex-col gap-1">
            <h3 className="text-meta text-muted-foreground">What they said was wrong</h3>
            <p className="border-l-2 border-activity pl-2.5 text-table text-pretty whitespace-pre-wrap">{t.note}</p>
          </section>
        )}
        <section aria-label="Signet's answer" className="flex flex-col gap-1">
          <h3 className="text-meta text-muted-foreground">Signet said{t.tools.length ? ` · ${t.tools.map((x) => toolCount(x.tool, x.calls)).join(", ")}` : ""}</h3>
          <p className="text-table text-pretty whitespace-pre-wrap text-muted-foreground">{t.answer || "Nothing but its tools."}</p>
        </section>
        <FlagReview turn_id={t.turn_id} label={t.label} decide={labelFlagAction} />
      </div>
    </Card>
  );
}

/**
 * Settings › System › Flagged answers: the answers people said were wrong, with what they asked
 * and what they said. A super admin calls each a real miss or fine; a real miss becomes an eval
 * case with `scripts/ask-case-from-turn.ts`. A person chose to show these; nothing else of anyone's
 * conversations is on this page.
 */
export default async function FlaggedAnswersPage() {
  await showViewerTimes();
  const gate = await superAdmin();
  if (!gate.ok) {
    return (
      <PageFrame width="reading">
        <PageHeader title="Flagged answers" />
        <EmptyCard id="flags-h" band="Flagged answers" icon={Flag} title="Only a super admin can see flagged answers." action={<TextLink href="/settings/system">Back to System</TextLink>} />
      </PageFrame>
    );
  }
  const all = flaggedTurns(getDb());
  const open = all.filter((t) => !t.label);
  const looked = all.filter((t) => t.label);
  return (
    <PageFrame width="reading">
      <PageHeader title="Flagged answers" meta={open.length ? `${open.length} to look at` : all.length ? "All looked at" : undefined} />
      {all.length === 0 ? (
        <EmptyCard
          id="flags-h"
          band="Flagged answers"
          icon={Flag}
          title="No answers flagged yet. A person flags one with This was wrong under one of Signet's answers."
          action={<TextLink href="/settings/system#ask">See Ask&rsquo;s turns on System</TextLink>}
        />
      ) : (
        <>
          {open.map((t) => (
            <Flagged key={t.turn_id} t={t} />
          ))}
          {looked.map((t) => (
            <Flagged key={t.turn_id} t={t} />
          ))}
        </>
      )}
    </PageFrame>
  );
}
