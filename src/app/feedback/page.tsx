import { MessageSquareText } from "lucide-react";
import { FeedbackReply } from "@/components/feedback/feedback-reply";
import { SendFeedbackButton } from "@/components/feedback/send-feedback-button";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { StatePill } from "@/components/tsi/state-pill";
import { SubNav } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { FEEDBACK_STATUS } from "@/lib/domain/enums";
import { allFeedback, answersFeedback, KIND_WORDS, markFeedbackSeen, myFeedback, OPEN_STATUSES, STATUS_WORDS, type FeedbackView } from "@/lib/feedback/notes";
import { countGrouped } from "@/lib/format/count";
import { monthDayTime } from "@/lib/format/date";
import { shownMe } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { cn } from "@/lib/utils";

export async function generateMetadata(props: PageProps<"/feedback">) {
  const person = await shownMe();
  const everyone = (await props.searchParams).view === "all" && person.role === "super_admin" && answersFeedback(getDb(), person.actorId);
  return { title: everyone ? "Everyone's feedback · Signet" : "Feedback · Signet" };
}
export const dynamic = "force-dynamic";

/** The answerer's choices: a question is said from their side, as the sender's to answer. */
const STATUSES = FEEDBACK_STATUS.map((s) => ({ value: s, label: s === "question" ? "Question for the sender" : STATUS_WORDS[s] }));

function whereOf(n: FeedbackView): string | null {
  const page = n.page_title?.replace(/\s*·\s*Signet$/, "") ?? null;
  return [n.rfp?.rfp_name, page && page !== n.rfp?.rfp_name ? page : null].filter(Boolean).join(" · ") || n.path;
}

/** Where a note stands, said from where the reader sits: a question waits on its sender, by name, on someone else's card. */
function statusWords(n: FeedbackView, othersNote: boolean): string {
  return othersNote && n.status === "question" ? `Waiting on ${n.sender.split(" ")[0]}` : STATUS_WORDS[n.status];
}

function Note({ n, answers, showSender }: { n: FeedbackView; answers: boolean; showSender: boolean }) {
  const where = whereOf(n);
  const open = (OPEN_STATUSES as readonly string[]).includes(n.status);
  return (
    <Card
      title={showSender ? n.sender : KIND_WORDS[n.kind]}
      lead={showSender ? <span className="text-meta font-normal text-muted-foreground">{KIND_WORDS[n.kind]}</span> : undefined}
      meta={
        <span className="flex items-center gap-2">
          <StatePill mine={!showSender && n.status === "question"} done={!open}>
            {statusWords(n, showSender)}
          </StatePill>
          {monthDayTime(n.sent_at)}
        </span>
      }
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        {where && (
          <p className="text-meta text-muted-foreground">
            {n.path ? (
              <TextLink inline href={n.path}>
                {where}
              </TextLink>
            ) : (
              where
            )}
            {answers && (n.viewport || n.build) ? ` · ${[n.viewport, n.build && `build ${n.build}`].filter(Boolean).join(" · ")}` : ""}
          </p>
        )}
        <p className="text-body text-pretty whitespace-pre-wrap">{n.body}</p>
        {n.has_picture && (
          <a href={`/api/feedback/${n.note_id}/picture`} target="_blank" rel="noreferrer" className="self-start">
            {/* eslint-disable-next-line @next/next/no-img-element -- the app's own route, behind the session */}
            <img src={`/api/feedback/${n.note_id}/picture`} alt="The picture sent with the note" loading="lazy" className="max-h-56 rounded-sm border border-border object-contain object-top" />
          </a>
        )}
        {n.replies.length > 0 && (
          <ol className="flex flex-col gap-2 border-t border-divider pt-3">
            {n.replies.map((r) => (
              <li key={r.reply_id} className={cn("flex flex-col gap-0.5", !r.mine && "border-l-2 border-link pl-2.5")}>
                <span className="text-meta text-muted-foreground">
                  {r.author} · {monthDayTime(r.written_at)}
                </span>
                <p className="text-table text-pretty whitespace-pre-wrap">{r.body}</p>
              </li>
            ))}
          </ol>
        )}
        <FeedbackReply note_id={n.note_id} answers={answers} status={n.status} statuses={STATUSES} />
      </div>
    </Card>
  );
}

/**
 * D-239. My feedback: the notes a person sent the team, where each stands and the answers, with a
 * reply box on each. Opening it counts every answer as seen, so Today stops showing them. A super
 * admin also sees Everyone's, where they answer and say where each stands; a Claude triage loop
 * answers the same notes through their agent key, as Signet.
 */
export default async function FeedbackPage(props: PageProps<"/feedback">) {
  await showViewerTimes();
  const person = await shownMe();
  const db = getDb();
  const answers = person.role === "super_admin" && answersFeedback(db, person.actorId);
  const everyone = answers && (await props.searchParams).view === "all";
  const notes = everyone ? allFeedback(db) : myFeedback(db, person.actorId);
  if (!everyone) markFeedbackSeen(db, person.actorId);
  const open = notes.filter((n) => (OPEN_STATUSES as readonly string[]).includes(n.status)).length;
  return (
    <PageFrame width="reading">
      <PageHeader
        // P-1, the charter: one title; the tabs say whose notes, and the facts line counts what the view holds.
        title="Feedback"
        // An empty view says so in its empty state, not as "0 sent by you" above it.
        meta={notes.length ? `${everyone ? countGrouped(notes.length, "note") : `${notes.length.toLocaleString()} sent by you`}${open ? ` · ${open.toLocaleString()} open` : ""}` : undefined}
        nav={
          answers ? (
            <SubNav
              label="Whose feedback"
              items={[
                { href: "/feedback", label: "Mine", active: !everyone },
                { href: "/feedback?view=all", label: "Everyone's", active: everyone },
              ]}
            />
          ) : undefined
        }
      />
      {notes.length === 0 ? (
        <EmptyState icon={MessageSquareText}
          variant="panel"
          className="max-w-measure"
          title={everyone ? "Nobody has sent feedback yet." : "You have not sent feedback yet."}
          action={everyone ? undefined : <SendFeedbackButton />}
        />
      ) : (
        notes.map((n) => <Note key={n.note_id} n={n} answers={answers} showSender={everyone} />)
      )}
    </PageFrame>
  );
}
