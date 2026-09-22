import Link from "next/link";
import { OwnerForm } from "@/components/work/owner-form";
import { StateChip } from "./chips";
import { dueInLabel, formatDeadline, formatDateTime, daysUntil } from "./dates";
import { label } from "./labels";

export interface WorkspaceHeaderProps {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  lifecycle_state: string;
  support_tier: string | null;
  submission_deadline: string | null;
  submission_timezone: string | null;
  owner_name: string | null;
  lead_name: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  blocker: string | null;
  cost_usd: number;
  /** Owner assignment (WO-command-center item 5) needs the ids and the roster, not just the names. */
  owner_id: string | null;
  lead_id: string | null;
  actor_id: string;
  roster: Array<{ person_id: string; name: string }>;
}

function Field({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase text-muted-foreground">{term}</dt>
      <dd className="mt-0.5 text-[15px]">{children}</dd>
    </div>
  );
}

/** The handoff record (BR-020): where it is, who owns it, what is next, what is blocked. */
export function WorkspaceHeader(props: WorkspaceHeaderProps) {
  const days = daysUntil(props.submission_deadline);
  const urgent = days !== null && days <= 3;
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <h1 className="text-balance text-xl font-semibold">{props.rfp_name}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{props.issuer_name}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <StateChip state={props.lifecycle_state} />
          {props.support_tier ? (
            <span className="inline-flex items-center rounded-sm border border-accent/40 bg-accent/10 px-2 py-0.5 text-xs font-semibold text-foreground">
              {label(props.support_tier)}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-sm border border-border px-2 py-0.5 text-xs text-muted-foreground">
              Tier not assigned
            </span>
          )}
        </div>
        <span className="ml-auto whitespace-nowrap rounded-sm border border-border px-2 py-1 text-xs tabular-nums text-muted-foreground">
          Model spend <span className="font-semibold text-foreground">${props.cost_usd.toFixed(props.cost_usd < 1 ? 4 : 2)}</span>
        </span>
      </div>

      <dl className="grid gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field term="Submission deadline">
          <span className="tabular-nums">{formatDeadline(props.submission_deadline, props.submission_timezone)}</span>
          <span className={`mt-0.5 block text-xs font-semibold ${urgent ? "text-gov-red" : "text-muted-foreground"}`}>
            {dueInLabel(props.submission_deadline)}
          </span>
        </Field>
        <Field term="Owner and lead">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={props.owner_name ? undefined : "text-gov-amber"}>{props.owner_name ?? "Unassigned"}</span>
            <OwnerForm
              rfp_id={props.rfp_id}
              actor_id={props.actor_id}
              owner_id={props.owner_id}
              lead_id={props.lead_id}
              roster={props.roster}
            />
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">Lead: {props.lead_name ?? "Unassigned"}</span>
        </Field>
        <Field term="Next action">
          {props.next_action ?? <span className="text-muted-foreground">None set</span>}
          <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">
            {props.next_action_due_at ? `Due ${formatDateTime(props.next_action_due_at)}` : "No due date"}
          </span>
        </Field>
        <Field term="Blocker">
          {props.blocker ? (
            <span className="inline-flex items-center rounded-sm bg-gov-blocked px-2 py-0.5 text-xs font-semibold text-gov-blocked-foreground">
              {props.blocker}
            </span>
          ) : (
            <span className="text-muted-foreground">None</span>
          )}
        </Field>
      </dl>
    </div>
  );
}

export const WORKSPACE_TABS = [
  { segment: "package", label: "Package" },
  { segment: "extraction", label: "Extraction" },
  { segment: "requirements", label: "Requirements" },
  { segment: "decision", label: "Decision" },
  { segment: "plan", label: "Plan" },
  { segment: "drafting", label: "Drafting" },
  { segment: "review", label: "Review" },
  { segment: "export", label: "Export" },
  { segment: "submission", label: "Submission" },
  { segment: "timeline", label: "Timeline" },
] as const;

export function WorkspaceTabs({ rfpId, active }: { rfpId: string; active: string }) {
  return (
    <nav aria-label="RFP sections" className="mt-4 mb-5 overflow-x-auto border-b border-border">
      <ul className="flex min-w-max gap-1">
        {WORKSPACE_TABS.map((tab) => {
          const on = tab.segment === active;
          return (
            <li key={tab.segment}>
              <Link
                href={`/rfps/${rfpId}/${tab.segment}`}
                aria-current={on ? "page" : undefined}
                className={`-mb-px block rounded-t-sm border-b-2 px-3 py-2 text-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${
                  on ? "border-accent font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
