import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction, seesLink, type ActionContext, type ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { gateway as appGateway } from "@/lib/ai-gateway/index";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { continueChain } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { INTAKE_REVIEW_OUTCOME, INTAKE_SOURCE_CHANNEL, LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { intake_events, package_items, people, rfp_opportunities } from "@/lib/domain/schema";
import { entityForLine, isEntity } from "@/lib/rfp/entity";
import { CLIENT_SHORT_NAME_MAX } from "@/lib/rfp/details";
import { readRfxType } from "@/lib/rfp/rfx-type";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { cleanLine } from "@/lib/shell/clean-text";
import { addIntakeToRfp } from "./addenda";
import { classifyInBackground } from "./auto-classify";
import { classificationFailures, classifyIntake, convertToRfp, createIntakeEvent, findDuplicateCandidates, intakeDetail, reviewIntake } from "./intake";
import { decisionItem, routeChoices } from "./intake-view";
import { importedIds, resultLines, type MailboxActResult } from "./mailbox/lines";
import { configuredMailboxSource, pullMailbox } from "./mailbox/sources";
import { CLOSING_HELP, INTAKE_OUTCOMES, NEW_PERSON, ROUTED_OUTCOME } from "./outcomes";
import { shareRoute, type RouteShare } from "./route-share";

/**
 * Intake, defined once. The page's buttons serve these through
 * `serverAction` in `app/intake/actions.ts`; Ask runs the same definitions. Adding a notice, reading
 * items, checking the mailbox, adding an item to an RFP and converting one go on a card a person
 * presses; recording an outcome and a fresh route link are a person's word (confirm). Adding someone
 * new to route to stays on the page (`addRoutePerson`), since it can touch the operator's list.
 *
 * Words an intake item holds are the sender's, even when a person typed them in from Ask: every
 * read of an item labels them as outside words (`ask/views/intake*.ts`), and an item made from Ask
 * says so in its message reference, so its page and its record show where it came from.
 */

export interface IntakeResult {
  ok: boolean;
  error?: string;
  /** Shown as a notice rather than an error: the work went through in a degraded way. */
  notice?: string;
  intake_event_id?: string;
  rfp_id?: string;
  /** D-176: a routed item's link and note, shown once to the router at the button. */
  share?: RouteShare;
  /** The link alone, for the maker pressing their Ask card (`linkFor`). */
  path?: string;
  expires_at?: string;
}

type Preview = ActionPreview | ActionRefusal;

/**
 * A routed item's link for the person who made an Ask card and pressed it, as its button shows it
 * once; nobody else's result holds it. `path` is a token key, so `runAction` takes it out for anyone else too.
 */
const linkFor = (ctx: ActionContext, share: RouteShare): { path?: string; expires_at?: string } => (seesLink(ctx) ? { path: share.path, expires_at: share.expires_at } : {});

const nope = (message: string) => refuse("invalid_input", message);
/** Intake feeds Today, RFPs and the shell's counts, so every intake act refreshes every page. */
const everywhere = () => ["/"];
const intake_event_id = z.string().min(1).describe("The intake item's id, from Intake.");
const optional = (what: string) => z.string().nullish().describe(`${what}, or null for none.`);

const itemOf = (db: Db, id: string) => db.select().from(intake_events).where(eq(intake_events.intake_event_id, id)).get();
type Item = NonNullable<ReturnType<typeof itemOf>>;
const named = (row: Item) => quoted(row.subject_line?.trim() || "the item with no subject");
/** An item already on an RFP, or closed, takes no further decision from Ask. */
const decided = (row: Item) => Boolean(row.converted_rfp_id) || row.review_outcome === "deleted_untracked" || row.review_outcome === "passed_before_zoho";
const itemVersion = (row: Item) => ({ [`intake_events:${row.intake_event_id}`]: digest(row.updated_at, row.review_outcome, row.classification) });
const gatewayOf = (ctx: ActionContext) => ctx.gateway ?? appGateway;

/** The item an act names, or the refusal for one that is gone or already decided. */
function openItem(db: Db, id: string): Item | ActionRefusal {
  const row = itemOf(db, id);
  if (!row) return refusal("intake_missing");
  if (decided(row)) return refusal("intake_decided");
  return row;
}
const isRefusal = (r: Item | ActionRefusal): r is ActionRefusal => "code" in r;

/** The press of an outside agent's card runs under its request (`cards.ts`): `agent-request-<id>`. */
const AGENT_REQUEST = /^agent-request-(.+)$/;

/**
 * An item a person made from Ask or from an outside agent's card: the turn or request it came from,
 * so its page and record say where it came from. A plain button press has none.
 */
function askReference(p: Principal): string | null {
  if (p.turn_id) return `ask-turn:${p.turn_id}`;
  const agent = AGENT_REQUEST.exec(p.correlation_id);
  if (agent) return `agent-request:${agent[1]}`;
  return p.via === "button" ? null : `ask-turn:${p.correlation_id}`;
}
export const isAskReference = (ref: string | null | undefined) => Boolean(ref?.startsWith("ask-turn:"));
export const isAgentReference = (ref: string | null | undefined) => Boolean(ref?.startsWith("agent-request:"));

/** I-01: new items are read as they arrive. The page shows the suggestion on its next load. */
function readOnArrival(db: Db, ctx: ActionContext, ids: string[]) {
  if (ids.length > 0) classifyInBackground(db, gatewayOf(ctx), ids);
}

const NewIntake = z.object({
  source_channel: z.enum(INTAKE_SOURCE_CHANNEL, { error: "Pick how this arrived." }).describe(`How it arrived: one of ${INTAKE_SOURCE_CHANNEL.join(", ")}.`),
  subject: z.string().describe("The notice's subject line, as it arrived."),
  source_name: optional("Where it came from, such as a portal or a person"),
  sender_name: optional("The sender's name"),
  sender_email: optional("The sender's email address"),
  portal_name: optional("The buyer portal's name"),
  portal_url: optional("The notice's address on the portal"),
  notes: optional("Notes for whoever decides it"),
  files: z.array(z.any()).nullish().describe("Files, from the page's New intake button only; null for none."),
});
type NewIntakeInput = z.output<typeof NewIntake>;

/** The row a new item gets, cleaned as the page always has: exactly what its card shows. */
function newIntakeFields(i: NewIntakeInput) {
  return {
    source_channel: i.source_channel,
    subject: cleanLine(i.subject),
    source_name: cleanLine(i.source_name) || null,
    sender: { name: cleanLine(i.sender_name) || null, email: cleanLine(i.sender_email, 320) || null },
    portal: { name: cleanLine(i.portal_name) || null, url: cleanLine(i.portal_url, 2048) || null },
    notes: (i.notes ?? "").trim() || null,
  };
}

const CLOSES = ["deleted_untracked", "passed_before_zoho"] as const;

const personName = (db: Db, id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name;

/**
 * An intake item's outcome on Ask's always-human card, drawn from the item alone. Its outcomes are those
 * the item's outcome form records without moving files (converting and adding to an RFP are their own acts), in the form's
 * order and words, with the classifier's read marked suggested as the form marks it; who it goes to is one of the people the
 * form routes to. An item already on an RFP or closed takes no decision from Ask.
 */
function reviewPreview(db: Db, i: { intake_event_id: string }): Preview {
  const row = openItem(db, i.intake_event_id);
  if (isRefusal(row)) return row;
  const suggested = decisionItem(db, row, classificationFailures(db).has(row.intake_event_id)).suggestedOutcome;
  const outcomes = INTAKE_OUTCOMES.map((o) => ({ value: o.value, label: o.label, ...(CLOSING_HELP[o.value] ? { hint: CLOSING_HELP[o.value] } : {}) }));
  const to = routeChoices(db).map((p) => ({ value: p.person_id, label: p.name, ...(p.hint ? { hint: p.hint } : {}) }));
  const offered = outcomes.some((o) => o.value === suggested) ? suggested : null;
  return {
    says: `${row.review_outcome ? "Change the outcome of" : "Record an outcome for"} ${named(row)} under your name`,
    versions: { ...itemVersion(row), [`intake_offers:${row.intake_event_id}`]: digest(offered, to.map((p) => [p.value, p.label])) },
    offers: { review_outcome: { options: outcomes, suggested: offered }, routed_to: { options: to } },
    from: row.source_channel === "portal_notification" ? "portal_listing" : "intake_email",
  };
}

export const INTAKE_ACTIONS = {
  /** A notice that arrived some other way: a person types or pastes it in. Files come from the page only. */
  intake_create: defineAction({
    name: "intake_create",
    title: "Add a notice to Intake",
    describe: "Adds an RFP notice that arrived some other way to Intake, from its subject, sender and notes, for a person to decide.",
    class: "do",
    who: "writer",
    undo: "none",
    input: NewIntake,
    refresh: everywhere,
    buttonOnly: (i) => (i.files?.length ? nope("Files go on from Intake's New intake button. Add the notice here, then its files there.") : undefined),
    preview: (i): Preview => {
      const f = newIntakeFields(i);
      if (!f.subject) return nope("A subject is required, it is how duplicates are found.");
      return {
        says: `Add ${quoted(f.subject)} to Intake${f.sender.name || f.sender.email ? ` from ${f.sender.name ?? f.sender.email}` : ""}`,
        shows: f,
        versions: { [`intake_events:new`]: digest(f) },
        from: f.source_channel === "portal_notification" ? "portal_listing" : "intake_email",
      };
    },
    lasting: "The notice goes on Intake for everyone, is read on arrival with the read charged to whoever presses, and its record keeps who added it and from where.",
    run: async (i, ctx): Promise<IntakeResult> => {
      const f = newIntakeFields(i);
      if (!f.subject) return { ok: false, error: "A subject is required, it is how duplicates are found." };
      const files: Array<{ original_filename: string; buffer: Buffer }> = [];
      for (const entry of i.files ?? []) {
        if (!(entry instanceof Blob) || entry.size === 0) continue;
        files.push({ original_filename: (entry as File).name, buffer: Buffer.from(await entry.arrayBuffer()) });
      }
      const { db, principal } = ctx;
      const row = createIntakeEvent(db, { ...f, files, raw_message_reference: askReference(principal), actor_id: principal.actor_id });
      findDuplicateCandidates(db, row.intake_event_id);
      readOnArrival(db, ctx, [row.intake_event_id]);
      return { ok: true, intake_event_id: row.intake_event_id };
    },
  }),

  /** AI-TASK-001, again or for an item that arrived before reading on arrival. A refused provider comes back as a notice. */
  intake_classify: defineAction({
    name: "intake_classify",
    title: "Read an intake item",
    describe: "Reads one intake item and suggests what it is and what to do with it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ intake_event_id }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const row = openItem(db, i.intake_event_id);
      if (isRefusal(row)) return row;
      return { says: `${row.classification === "unclassified" ? "Read" : "Read again"} ${named(row)} and suggest what to do with it`, versions: itemVersion(row), from: row.source_channel === "portal_notification" ? "portal_listing" : "intake_email" };
    },
    lasting: "The model's suggestion replaces the item's last one, and the read is charged to whoever presses.",
    run: async (i, ctx): Promise<IntakeResult | ActionRefusal> => {
      if (await allowanceUsedUp(ctx.db, ctx.principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(ctx.db, ctx.principal.actor_id) });
      const { db } = ctx;
      if (!itemOf(db, i.intake_event_id)) return { ok: false, error: "That intake item is gone. Reload the page." };
      const result = await classifyIntake(db, gatewayOf(ctx), i.intake_event_id, `intake-${i.intake_event_id}`);
      findDuplicateCandidates(db, i.intake_event_id);
      if (result.status === "unavailable") return { ok: true, notice: "The classifier couldn't read this one. Route it by hand; nothing waits on it." };
      if (result.status === "cannot_complete_safely") return { ok: true, notice: `The model declined and sent this to owner review. ${result.message}` };
      return { ok: true };
    },
  }),

  /** I-01: every item still waiting on a first read, in the background. */
  intake_classify_waiting: defineAction({
    name: "intake_classify_waiting",
    title: "Read every waiting intake item",
    describe: "Reads every intake item still waiting on a first read, in the background.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: everywhere,
    preview: (_i, { db }): Preview => {
      const ids = waiting(db);
      if (!ids.length) return nope("Nothing is waiting to be read.");
      return { says: `Read the ${ids.length === 1 ? "1 item" : `${ids.length} items`} on Intake still waiting to be read`, versions: { intake_waiting: digest(ids) } };
    },
    lasting: "Each item's suggestion is saved as its read finishes, and the reads are charged to whoever presses.",
    run: async (_i, ctx): Promise<IntakeResult | ActionRefusal> => {
      if (await allowanceUsedUp(ctx.db, ctx.principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(ctx.db, ctx.principal.actor_id) });
      const ids = waiting(ctx.db);
      readOnArrival(ctx.db, ctx, ids);
      return { ok: true, notice: ids.length ? `Reading ${ids.length} ${ids.length === 1 ? "item" : "items"}. Suggestions appear as each one finishes.` : "Nothing is waiting to be read." };
    },
  }),

  /** Check mailbox: pull from the configured source (the folder today, Graph once Entra access exists). */
  intake_check_mailbox: defineAction({
    name: "intake_check_mailbox",
    title: "Check the mailbox",
    describe: "Reads the intake mailbox now and adds each new email to Intake, as Check mailbox does.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: everywhere,
    preview: (): Preview => {
      const status = configuredMailboxSource().status();
      if (!status.ready) return nope(`${status.detail}, so there is no mailbox to check yet.`);
      return { says: "Check the mailbox and add each new email to Intake", versions: { mailbox: digest(status.kind, status.detail) } };
    },
    lasting: "Each new email becomes an intake item for a person to decide, read on arrival and charged to whoever presses.",
    run: async (_i, ctx): Promise<MailboxActResult | ActionRefusal> => {
      if (await allowanceUsedUp(ctx.db, ctx.principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(ctx.db, ctx.principal.actor_id) });
      const source = configuredMailboxSource();
      const status = source.status();
      const result = await pullMailbox(ctx.db, source);
      if (!result.ok) return { ok: false, error: result.error, source: status.detail, imported: 0, duplicates: 0, failed: 0, lines: [] };
      readOnArrival(ctx.db, ctx, importedIds(result));
      return { ok: true, imported: result.imported, duplicates: result.duplicates, failed: result.failed, lines: resultLines(result), warnings: result.warnings, source: status.detail };
    },
  }),

  /** I-02: an addendum or Q&A for an RFP already on file. Its files join that package. */
  intake_add_to_rfp: defineAction({
    name: "intake_add_to_rfp",
    title: "Add an intake item to an RFP",
    describe: "Adds an intake item, an addendum or Q&A, to an RFP already on file: its files join that RFP's package.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ intake_event_id, rfp_id: z.string().min(1, { error: "Pick the RFP this belongs to." }).describe("The RFP's id."), reason: optional("Why it belongs there") }),
    rfp: (i) => i.rfp_id,
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const row = openItem(db, i.intake_event_id);
      if (isRefusal(row)) return row;
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
      if (!rfp) return refusal("act_rfp_missing");
      const files = intakeDetail(db, row.intake_event_id).files.length;
      return {
        says: `Add ${named(row)} to ${rfp.rfp_name}${files ? `, with its ${files === 1 ? "file" : `${files} files`}` : ""}`,
        versions: { ...itemVersion(row), [`rfp_state:${rfp.rfp_id}`]: digest(rfp.lifecycle_state) },
        from: row.source_channel === "portal_notification" ? "portal_listing" : "intake_email",
      };
    },
    lasting: "Its files join that RFP's package and are read again there, and the item closes as added.",
    run: async (i, ctx): Promise<IntakeResult> => {
      const { db, principal } = ctx;
      try {
        const r = await addIntakeToRfp(db, { intake_event_id: i.intake_event_id, rfp_id: i.rfp_id, added_by: principal.actor_id, reason: i.reason?.trim() || null });
        // An addendum's files re-run the inventory, as adding files on Package does.
        if (r.files > 0) continueChain(db, gatewayOf(ctx), r.rfp_id, "files_added");
        return { ok: true, intake_event_id: i.intake_event_id, rfp_id: r.rfp_id };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  }),

  /** Review then convert, in that order, both attributed to the person who pressed. Nikki's triage call. */
  intake_convert: defineAction({
    name: "intake_convert",
    title: "Convert an intake item to an RFP",
    describe: "Makes an RFP from an intake item, with its files as the package, and closes the item as converted.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      intake_event_id,
      rfp_name: z.string().describe("The RFP's name."),
      issuer_name: z.string().describe("The buyer issuing it."),
      client_short_name: optional('The buyer\'s short name the drafts use, such as "FAU"'),
      line_of_business: z.enum(LINE_OF_BUSINESS, { error: "Pick a line of business." }).describe(`One of ${LINE_OF_BUSINESS.join(", ")}.`),
      entity: z.string().nullish().describe("The TSI entity that bids, or null for the line's own."),
      solicitation_number: optional("The buyer's solicitation number"),
      rfx_type: optional("The RFP type"),
      due: z.string().nullish().describe("The due day, as YYYY-MM-DD, or null when nobody knows yet."),
      reason: optional("Why it's worth pursuing"),
    }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const row = openItem(db, i.intake_event_id);
      if (isRefusal(row)) return row;
      const bad = convertProblem(i);
      if (bad) return nope(bad);
      return {
        says: `Make the RFP ${quoted(cleanLine(i.rfp_name))} from ${cleanLine(i.issuer_name)} out of ${named(row)}`,
        shows: { rfp_name: cleanLine(i.rfp_name), issuer_name: cleanLine(i.issuer_name), ...(cleanLine(i.client_short_name) ? { client_short_name: cleanLine(i.client_short_name) } : {}), line_of_business: i.line_of_business, due: i.due?.trim() || null },
        versions: itemVersion(row),
        from: row.source_channel === "portal_notification" ? "portal_listing" : "intake_email",
      };
    },
    lasting: "The RFP goes on the list for everyone with the item's files as its package, and the item closes as converted.",
    run: async (i, ctx): Promise<IntakeResult> => {
      const bad = convertProblem(i);
      if (bad) return { ok: false, error: bad };
      const { db, principal } = ctx;
      const converted_by = principal.actor_id;
      try {
        reviewIntake(db, { intake_event_id: i.intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: converted_by, reason: i.reason?.trim() ?? "" });
        const result = await convertToRfp(db, {
          intake_event_id: i.intake_event_id,
          converted_by,
          rfp_name: cleanLine(i.rfp_name),
          issuer_name: cleanLine(i.issuer_name),
          client_short_name: cleanLine(i.client_short_name) || null,
          line_of_business: i.line_of_business as LineOfBusiness,
          entity: isEntity(i.entity ?? "") ? (i.entity as Parameters<typeof convertToRfp>[1]["entity"]) : entityForLine(i.line_of_business),
          solicitation_number: cleanLine(i.solicitation_number) || null,
          // What the person kept of intake's draft. A blank type is nobody's read.
          rfx_type: readRfxType(i.rfx_type ?? ""),
          submission_deadline: i.due?.trim() || null,
        });
        // The files that came with the notice are the package's first files: classify them now, as adding files does.
        if (db.select({ id: package_items.package_item_id }).from(package_items).where(eq(package_items.rfp_id, result.rfp_id)).limit(1).get()) {
          continueChain(db, gatewayOf(ctx), result.rfp_id, "files_added");
        }
        return { ok: true, intake_event_id: i.intake_event_id, rfp_id: result.rfp_id };
      } catch (error) {
        return { ok: false, error: plainError(error) };
      }
    },
  }),

  /** Every routing decision but converting and adding to an RFP. `reviewIntake` is the only writer of the outcome. */
  intake_review: defineAction({
    name: "intake_review",
    title: "Record an intake outcome",
    describe: "Records what happens to an intake item: closed, passed on, routed to someone for a look, parked or left waiting.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      intake_event_id,
      review_outcome: z.enum(INTAKE_REVIEW_OUTCOME, { error: "Pick an outcome." }).describe(`The outcome: one of ${[...CLOSES, "routed", "parked", "pending"].join(", ")}.`),
      reason: optional("Why; closing or passing needs one"),
      routed_to: z.string().nullish().describe("The person it goes to, from People, or null when it isn't routed."),
    }),
    // The outcome, who it goes to and the reason are the person's, as the item's outcome form asks them.
    // Closing needs a reason, which the run asks for (`reviewProblem`): only the outcome is needed every time.
    person: [
      { name: "review_outcome", label: "Outcome", kind: "choice", required: true },
      { name: "routed_to", label: "Who it goes to", kind: "choice", required: true, when: { field: "review_outcome", is: [ROUTED_OUTCOME] } },
      { name: "reason", label: "Reason" },
    ],
    refresh: everywhere,
    preview: (i, { db }) => reviewPreview(db, i),
    lasting: "Routing makes a link the person answers with no account, emailed to them when email is on.",
    run: async (i, ctx): Promise<IntakeResult> => {
      const { db, principal } = ctx;
      const bad = reviewProblem(db, i);
      if (bad) return bad;
      const reviewed_by = principal.actor_id;
      try {
        reviewIntake(db, { intake_event_id: i.intake_event_id, review_outcome: i.review_outcome, reviewed_by, reason: i.reason?.trim() ?? "", routed_to: i.routed_to?.trim() ?? "" });
      } catch (error) {
        const message = (error as Error).message;
        return { ok: false, error: message.startsWith("close_reason_present") ? "Closing an intake event needs a reason. Say why it is not a fit." : message };
      }
      if (i.review_outcome !== "routed") return { ok: true, intake_event_id: i.intake_event_id };
      const share = await shareRoute(db, i.intake_event_id, reviewed_by);
      if ("error" in share) return { ok: true, intake_event_id: i.intake_event_id, notice: `Routed. ${share.error}` };
      // The link's token is the button's alone: whatever else ran this hears that it went.
      return principal.via === "button" ? { ok: true, intake_event_id: i.intake_event_id, share } : { ok: true, intake_event_id: i.intake_event_id, notice: share.emailed_to ? `Routed, and the link was emailed to ${share.emailed_to}.` : `Routed. The link and note are on the item's page.`, ...linkFor(ctx, share) };
    },
  }),

  /** D-176: a fresh link and note for an item already routed. The old link stops working. */
  intake_route_link_again: defineAction({
    name: "intake_route_link_again",
    title: "Send a routed item's link again",
    describe: "Makes a fresh link and note for an intake item already routed to someone; the old link stops working.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ intake_event_id }),
    refresh: everywhere,
    person: [],
    preview: (i, { db }): Preview => {
      const row = itemOf(db, i.intake_event_id);
      if (!row) return refusal("intake_missing");
      if (row.review_outcome !== "routed") return nope(`${named(row)} isn't routed to anyone, so it has no link to send again.`);
      return { says: `Make a fresh link for ${named(row)}, so the old one stops working`, versions: itemVersion(row), from: row.source_channel === "portal_notification" ? "portal_listing" : "intake_email" };
    },
    run: async (i, ctx): Promise<IntakeResult> => {
      const { db, principal } = ctx;
      const share = await shareRoute(db, i.intake_event_id, principal.actor_id);
      if ("error" in share) return { ok: false, error: share.error };
      return principal.via === "button" ? { ok: true, intake_event_id: i.intake_event_id, share } : { ok: true, intake_event_id: i.intake_event_id, notice: share.emailed_to ? `A fresh link was emailed to ${share.emailed_to}.` : "A fresh link and note are on the item's page.", ...linkFor(ctx, share) };
    },
  }),
};

function waiting(db: Db): string[] {
  return db
    .select({ id: intake_events.intake_event_id })
    .from(intake_events)
    .where(and(isNull(intake_events.review_outcome), eq(intake_events.classification, "unclassified")))
    .all()
    .map((r) => r.id);
}

function convertProblem(i: { rfp_name: string; issuer_name: string; client_short_name?: string | null; due?: string | null }): string | null {
  if (!cleanLine(i.rfp_name)) return "Name the RFP.";
  if (!cleanLine(i.issuer_name)) return "Name the issuer.";
  if (cleanLine(i.client_short_name).length > CLIENT_SHORT_NAME_MAX) return `Keep the short name to ${CLIENT_SHORT_NAME_MAX} characters, like FAU.`;
  const due = i.due?.trim();
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return "Enter the due date as a day, or leave it blank.";
  return null;
}

/** What `review` refused before it was a definition, in its words, plus a person who isn't on People. */
function reviewProblem(db: Db, i: { review_outcome: string; reason?: string | null; routed_to?: string | null }): ActionRefusal | null {
  if (i.review_outcome === "converted_to_rfp_opportunity" || i.review_outcome === "added_to_rfp") return nope("That outcome moves files, so it has its own fields. Pick it again and fill them in.");
  if ((CLOSES as readonly string[]).includes(i.review_outcome) && !i.reason?.trim()) return nope("Closing an intake event needs a reason. Say why it is not a fit.");
  if (i.review_outcome !== "routed") return null;
  const to = i.routed_to?.trim();
  if (!to) return nope("Pick who it goes to.");
  // Someone not on the list yet is added first, on the page (`addRoutePerson`): never here.
  if (to === NEW_PERSON || !personName(db, to)) return refusal("person_missing");
  return null;
}
