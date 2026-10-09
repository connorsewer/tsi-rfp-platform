import { PrintSummaryButton } from "@/components/go-no-go/summary-actions";
import { SummaryDocument, SummaryPrintStyle } from "@/components/go-no-go/summary-document";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { monthDayYear } from "@/lib/format/date";
import { cleanedIn } from "@/lib/go-no-go/outside";
import { goNoGoVersion, newerGoNoGo } from "@/lib/go-no-go/store";
import { summaryWords } from "@/lib/go-no-go/words";
import { actorName } from "@/lib/shell/people";
import { viewerZone } from "@/lib/shell/viewer-zone";
import { formatDateTime } from "@/components/rfp/dates";
import type { FoundLink } from "./entry-view";
import { Frame, Notice, firstName } from "./frame";

/**
 * A go/no-go summary shared by link (D-018, D-176): the one frozen version the link names, drawn
 * from its event and checked against its hash, never from the live records. Planted lines are taken
 * out and sources are plain text, so the link opens nothing else. Reading it records nothing.
 * A newer version doesn't close the link: the page says one was made, and the sender can share it.
 */
export async function GoNoGoLinkView({ db, link }: { db: Db; link: FoundLink }) {
  const { request } = link;
  if (link.state === "revoked") {
    return (
      <Frame kind="Go/no-go summary">
        <Notice title="This link was withdrawn.">Ask the person who sent it for a new one.</Notice>
      </Frame>
    );
  }
  if (link.state === "expired") {
    return (
      <Frame kind="Go/no-go summary">
        <Notice title="This link has expired.">It stopped working on {formatDateTime(request.expires_at)}. Ask the person who sent it for a new one.</Notice>
      </Frame>
    );
  }
  const version = request.version === null ? null : goNoGoVersion(db, request.target_id, request.version);
  if (!version) {
    return (
      <Frame kind="Go/no-go summary">
        <Notice title="This summary can't be shown.">Ask the person who sent it for a new link.</Notice>
      </Frame>
    );
  }
  const zone = await viewerZone();
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const name = (id: string) => actorName(id, roster);
  const words = summaryWords(cleanedIn(version.summary), { at: version.made_at, by: version.made_by }, name, zone);
  const newer = newerGoNoGo(db, request.target_id, version.sequence);
  const reader = roster.get(request.reviewer_person_id);
  return (
    <Frame kind="Go/no-go summary">
      <SummaryPrintStyle />
      <div className="flex flex-col gap-2 print:hidden">
        <p className="text-meta text-pretty text-tertiary">
          {reader ? `For ${firstName(reader)}, from ${firstName(name(request.requested_by))}. ` : ""}No account is needed and there&rsquo;s nothing to answer. The link works until {monthDayYear(request.expires_at, zone)}.
        </p>
        {newer && <p className="text-table text-pretty text-foreground">A newer summary was made on {monthDayYear(newer, zone)}. This is the version you were sent.</p>}
        <div>
          <PrintSummaryButton />
        </div>
      </div>
      <SummaryDocument words={words} cites="plain" />
    </Frame>
  );
}
