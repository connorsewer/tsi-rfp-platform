import { HowDoI, WhatsNew, type HelpTopicView, type WhatsNewView } from "@/components/help/help-page";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { VIEWS } from "@/lib/ask/views";
import { shownMe } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { atLeast, pressLine } from "@/lib/tour/how";
import { helpGroups, helpTopics, type HelpTopic } from "@/lib/tour/help";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { whatsNewFor, whatsNewHref } from "@/lib/tour/whats-new";

export async function generateMetadata(props: PageProps<"/help">) {
  return { title: (await props.searchParams).view === "new" ? "What is new · Help · Signet" : "Help · Signet" };
}

/** A page's name as its view gives it, or the route's last word. */
const pageName = (route: string) => VIEWS.find((v) => v.route === route)?.title ?? route;

const TOUR = /^\/today\?tour=/;

function topicView(t: HelpTopic): HelpTopicView {
  return {
    id: t.id,
    question: `How do I ${t.q}?`,
    words: t.words,
    answer: t.a,
    steps: t.ways.map((w) => (w.press.length ? `${pageName(w.start)}: ${pressLine(w.press)}` : `Open ${pageName(w.start)}`)),
    // A topic only a tour card shows gets Show me in the tour; every other topic's Show me opens its page.
    href: TOUR.test(t.href) ? null : t.href,
    tour: TOUR.test(t.href) ? t.href : null,
  };
}

const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** D-345. Help: How do I… and What is new, for the reader's role. */
export default async function HelpPage(props: PageProps<"/help">) {
  await showViewerTimes();
  const person = await shownMe();
  const role = person.role;
  const view = (await props.searchParams).view === "new" ? "new" : "how";
  const team = teamFeaturesOn();
  const groups = helpGroups(helpTopics(team).filter((t) => atLeast(role, t.who)), team).map((g) => ({ name: g.name, topics: g.topics.map(topicView) }));
  const lines: WhatsNewView[] = whatsNewFor(role).map((l) => ({ date: l.date, day: DAY.format(new Date(`${l.date}T12:00:00Z`)), place: l.place, text: l.text, href: whatsNewHref(l) }));
  return (
    <PageFrame>
      <PageHeader
        title="Help"
        nav={
          <SubNav
            label="Help"
            items={[
              { href: "/help", label: "How do I…", active: view === "how" },
              { href: "/help?view=new", label: "What is new", active: view === "new" },
            ]}
          />
        }
      />
      {view === "new" ? <WhatsNew lines={lines} /> : <HowDoI groups={groups} />}
    </PageFrame>
  );
}
