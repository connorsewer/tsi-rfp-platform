import Link from "next/link";
import { label } from "@/components/rfp/labels";
import { AwayControl } from "@/components/people/away-control";
import { getDb } from "@/lib/domain/db";
import { directoryView, type Contact } from "@/lib/people/directory";
import { setPersonAway } from "@/app/today/directory-actions";
import { TSI_ZONE } from "@/lib/time/zone";

export const metadata = { title: "People · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: TSI_ZONE });

function Who({ c, today }: { c: Contact | null; today: string }) {
  if (!c) return <span className="text-tertiary">Nobody</span>;
  const away = c.away_until && c.away_until >= today;
  return (
    <span title={[c.title, c.phone, c.email].filter(Boolean).join(" · ") || undefined}>
      {c.name}
      {away && <span className="text-muted-foreground"> (away)</span>}
    </span>
  );
}

/**
 * Audit T-10. The SME directory in one place (D-022): who answers each subject area and who
 * covers for them, and everyone on it with a way to mark them away ahead of time.
 * The list itself comes from the SME import; gaps are named on Today.
 */
export default function PeoplePage() {
  const { areas, people } = directoryView(getDb());
  const today = todayIso();
  const byDomain = Map.groupBy(areas, (a) => a.domain);
  return (
    <div className="flex max-w-[1000px] flex-col gap-6">
      <div>
        <h1 className="text-lg leading-6 font-semibold tracking-[-0.005em]">People</h1>
        <p className="max-w-[72ch] text-[13px] text-pretty text-muted-foreground">
          Who answers each subject area and who covers when they&rsquo;re out. Mark someone away and their questions go to the backup until they&rsquo;re back. Missing owners and
          backups show on <Link href="/today" className="text-link hover:underline">Today</Link>.
        </p>
      </div>

      <section aria-labelledby="areas-h" className="flex flex-col gap-2">
        <h2 id="areas-h" className="text-[15px] font-semibold">
          Subject areas <span className="font-normal text-tertiary tabular-nums">{areas.length}</span>
        </h2>
        {areas.length === 0 ? (
          <p className="rounded-md border border-dashed border-border-strong px-4 py-6 text-[13px] text-muted-foreground">No SME list has been loaded yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full text-[13px]">
              <thead className="border-b border-border text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Subject area</th>
                  <th scope="col" className="px-3 py-2 font-medium">Owner</th>
                  <th scope="col" className="px-3 py-2 font-medium">Backup</th>
                </tr>
              </thead>
              {[...byDomain.entries()].map(([domain, rows]) => (
                <tbody key={domain} className="border-b border-border last:border-b-0">
                  <tr>
                    <th scope="rowgroup" colSpan={3} className="bg-surface-subtle px-3 py-1.5 text-left text-xs font-medium text-muted-foreground">
                      {label(domain)}
                    </th>
                  </tr>
                  {rows.map((a) => (
                    <tr key={`${a.subject}|${a.line_of_business}`} className="border-t border-border first:border-t-0">
                      <td className="px-3 py-2">
                        {a.subject ?? label(domain)}
                        {a.line_of_business && <span className="text-tertiary"> · {label(a.line_of_business)}</span>}
                      </td>
                      <td className="px-3 py-2">
                        <Who c={a.owner} today={today} />
                      </td>
                      <td className="px-3 py-2">
                        <Who c={a.backup} today={today} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="people-h" className="flex flex-col gap-2">
        <h2 id="people-h" className="text-[15px] font-semibold">
          Everyone on the list <span className="font-normal text-tertiary tabular-nums">{people.length}</span>
        </h2>
        <ul className="divide-y divide-border rounded-md border border-border bg-surface">
          {people.map((p) => (
            <li key={p.person_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{p.name}</span>
                <span className="text-muted-foreground">
                  {p.department ? ` · ${p.department}` : ""}
                  {` · owns ${p.owns}${p.backs ? `, backs up ${p.backs}` : ""}`}
                </span>
              </span>
              <AwayControl personId={p.person_id} name={p.name} awayUntil={p.away_until} today={today} setAway={setPersonAway} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
