import { and, eq } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { continueChain, latestStepJob, startStep, STEP_PATH, STEP_WORKING } from "@/lib/chain/steps";
import { latestPackage } from "@/lib/decide/context";
import { decisionHistory } from "@/lib/decide/decision";
import type { Db } from "@/lib/domain/db";
import { SUBMISSION_METHOD, VERSION_STATUS } from "@/lib/domain/enums";
import { package_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isJobLive } from "@/lib/extract/jobs";
import type { SubmissionMethod } from "@/lib/extract/submission-method";
import { count } from "@/lib/format/count";
import { label } from "@/lib/rfp/labels";
import { rfpShortName } from "@/lib/rfp/short-name";
import { actorName } from "@/lib/shell/people";
import { addendumAdditions } from "./addendum-requirements";
import { ADDENDUM_DATE_FIELDS, ADDENDUM_DATE_WORDS, checkAddendum, impactOf, type AddendumDate } from "./addendum-impact";
import { correctPackageItem, roundOf } from "./corrections";
import { READABLE } from "./add-files";
import { BACKGROUND_KINDS, KEEP_UNREAD, settleRole, validRound } from "./file-roles";
import { DOCUMENT_TYPES } from "./document-types";
import { extractText } from "./extract-text";
import { replacesRefusal, setReplaces } from "./replaces";
import { removeFiles, removeFilesPreview } from "./remove-files";
import { undoFilesBatch } from "./remove-files-undo";

// D-283: Keep without reading is chosen only as a file is added, before any text is taken out; no correction sets it.
const SETTABLE_TYPES = DOCUMENT_TYPES.filter((t) => t !== KEEP_UNREAD);
const SETTABLE_KINDS = BACKGROUND_KINDS.filter((k) => k !== KEEP_UNREAD);
import { handleMissing, missingKey, missingState, plainMissing, reopenMissing, shownAs } from "./missing";
import { attestedOf } from "./package-page";
import { attestPackage } from "./portal-checklist";
import { confirmStageChecks, latestChecklist, setSubmissionMethod, STAGE_CHECKS, STAGE_NAME, stageStatus, triageDefaults, type CheckStage } from "./stage-checks";

/**
 * Files and checks, defined once. The page's buttons serve these through
 * `serverAction` in `app/rfps/[rfp_id]/package/actions.ts`; Ask and outside agents run the same
 * definitions. The Triage attestation and a stage's checks are a person's word (confirm). Handling a
 * suspected-missing item, reopening one, correcting a file and saying how the RFP is submitted run,
 * and Undo this turn reverses them (`./package-undo`, `@/lib/rfp/details-undo`). Reading the files
 * and checking an addendum go on a card: the read runs a model, and an addendum moves dates, sends
 * answers back and adds questions at once.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const rfp_id = z.string().min(1).describe("The RFP's id.");
const package_item_id = z.string().min(1).describe("The file's id, from the RFP's Files and checks page (files, or addenda_to_check).");
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];
const nope = (message: string) => refuse("invalid_input", message);

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a run starts. */
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

/** Where a person goes once the Triage checks are on the record, and what's next in words (D-151). */
function afterTriage(db: Db, id: string): { href?: string; next: string } {
  const root = `/rfps/${id}`;
  if (decisionHistory(db, id).length > 0) return { next: "" };
  if (latestPackage(db, id)) return { href: `${root}/decision`, next: "Next: the bid decision." };
  if (isJobLive(latestStepJob(db, id, "decision_package"))) return { href: `${root}/decision`, next: "The decision package is being written; the bid decision comes next." };
  for (const kind of ["coverage", "extraction", "inventory"] as const) {
    if (isJobLive(latestStepJob(db, id, kind))) return { href: `${root}/${STEP_PATH[kind]}`, next: `${STEP_WORKING[kind]}; the decision package follows.` };
  }
  return { next: "" };
}

/**
 * The item a caller names, from the list it is on. The page sends the reader's own words; Ask reads
 * the usual kinds in fixed words (`plainMissing`), so either names it. The list holds one item per
 * line, so a fixed line, or other words behind the same line, names one.
 */
function findItem(items: readonly string[], named: string): string | null {
  const key = missingKey(named);
  return items.find((i) => missingKey(i) === key) ?? items.find((i) => shownAs(i) === shownAs(named) || plainMissing(i)?.line === named.trim()) ?? null;
}

/** The item's newest event, so a card made on it reads moved_on once anyone handles or reopens it. */
function itemVersion(db: Db, id: string, item: string): string {
  const key = missingKey(item);
  const last = db
    .select({ id: workflow_events.event_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package.missing_handled")))
    .all()
    .concat(db.select({ id: workflow_events.event_id, metadata: workflow_events.metadata }).from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package.missing_reopened"))).all())
    .filter((e) => typeof e.metadata.item === "string" && missingKey(e.metadata.item) === key)
    .map((e) => e.id)
    .sort();
  return digest(key, last);
}

/** Which of a suspected-missing item's two acts: off the list as handled, or back on it. */
type MissingAct = "handle" | "reopen";

function missingPreview(db: Db, i: { rfp_id: string; item: string }, act: MissingAct): ActionRefusal | { item: string } {
  const state = missingState(db, i.rfp_id);
  const list = act === "handle" ? state.open : state.handled.map((h) => h.item);
  const item = findItem(list, i.item);
  if (!item) {
    const other = findItem(act === "handle" ? state.handled.map((h) => h.item) : state.open, i.item);
    if (other) return nope(act === "handle" ? "That item is already handled." : "That item is still on the Suspected missing list.");
    return nope("That item is not on this RFP's Suspected missing list. Read Files and checks again for its words.");
  }
  return { item };
}

const missingSays = (item: string) => plainMissing(item)?.line ?? quoted(item);

const fileRow = (db: Db, i: { rfp_id: string; package_item_id: string }) => {
  const row = db.select().from(package_items).where(eq(package_items.package_item_id, i.package_item_id)).get();
  return row && row.rfp_id === i.rfp_id ? row : undefined;
};

type Correction = { rfp_id: string; package_item_id: string; document_type?: string | null; version_status?: string | null; required_for_response?: boolean | null; requirements_source?: boolean | null; round?: number | null };

/** A partial correction over the file as it is: a field left out keeps its value, so the page's button, which sends every field, is unchanged. */
function corrected(row: typeof package_items.$inferSelect, i: Correction) {
  return {
    ...settleRole(row, i),
    required_for_response: i.required_for_response ?? row.required_for_response,
    requirements_source: i.requirements_source ?? row.requirements_source,
  };
}

const FIELD_WORDS = { document_type: "type", version_status: "version", required_for_response: "Required", requirements_source: "Read for requirements" } as const;
const valueWords = (k: keyof typeof FIELD_WORDS, v: unknown) => (typeof v === "boolean" ? (v ? "yes" : "no") : v == null ? "none" : label(String(v)).toLowerCase());

/** Item 4 S1, "Let Signet decide" on one file. */
function signetPreview(db: Db, i: Correction): Preview {
  const row = fileRow(db, i);
  if (!row) return nope("That file is not in this RFP's files. Read Files and checks again for its id.");
  return {
    says: `Let Signet decide ${quoted(row.original_filename ?? row.normalized_display_name)}: back to what the inventory gave it, and read or not by its type`,
    shows: { before: { requirements_source: row.requirements_source }, after: { requirements_source: null } },
    versions: { [`package_items:${row.package_item_id}`]: digest(row.document_type, row.version_status, row.required_for_response, row.requirements_source, roundOf(db, i.rfp_id, row.package_item_id)) },
    from: "buyer_file",
  };
}

function correctPreview(db: Db, i: Correction): Preview {
  const row = fileRow(db, i);
  if (!row) return nope("That file is not in this RFP's files. Read Files and checks again for its id.");
  const next = corrected(row, i);
  if (next.document_type === KEEP_UNREAD && row.document_type !== KEEP_UNREAD) return nope("A file is kept without reading only as it is added. Once added, Signet has read it.");
  if (next.document_type !== row.document_type && !(SETTABLE_TYPES as readonly string[]).includes(next.document_type)) return nope(`A file's type is one of ${SETTABLE_TYPES.join(", ")}.`);
  if (!(VERSION_STATUS as readonly string[]).includes(next.version_status)) return nope(`A file's version is one of ${VERSION_STATUS.join(", ")}.`);
  const changed = (Object.keys(FIELD_WORDS) as (keyof typeof FIELD_WORDS)[]).filter((k) => next[k] !== row[k]);
  if (i.round != null && !validRound(i.round)) return nope("The year of an earlier round is four digits, like 2023.");
  const year = roundOf(db, i.rfp_id, row.package_item_id);
  const yearNext = next.document_type === "earlier_round" ? (i.round ?? year) : null;
  if (next.document_type === "earlier_round" && yearNext === null) return nope("An earlier round needs its year, like 2023. Say which year.");
  const yearChanged = yearNext !== year;
  if (!changed.length && !yearChanged) return refusal("act_no_change", { what: "That file" });
  const words = [...changed.map((k) => `${FIELD_WORDS[k]} to ${valueWords(k, next[k])}`), ...(yearChanged ? [yearNext ? `year to ${yearNext}` : "no year"] : [])];
  return {
    says: `Correct ${quoted(row.original_filename ?? row.normalized_display_name)}: ${words.join(", ")}`,
    shows: {
      before: { ...Object.fromEntries(changed.map((k) => [k, row[k]])), ...(yearChanged ? { year } : {}) },
      after: { ...Object.fromEntries(changed.map((k) => [k, next[k]])), ...(yearChanged ? { year: yearNext } : {}) },
    },
    versions: { [`package_items:${row.package_item_id}`]: digest(row.document_type, row.version_status, row.required_for_response, row.requirements_source, year) },
    from: "buyer_file",
  };
}

/** D-524: what saying which file a new one replaces would do, or why it can't. */
function replacesPreview(db: Db, i: { rfp_id: string; package_item_id: string; replaces: string | null }): Preview {
  const row = fileRow(db, i);
  if (!row) return nope("That file is not in this RFP's files. Read Files and checks again for its id.");
  const why = replacesRefusal(db, i);
  if (why) return nope(why);
  if ((row.supersedes_package_item_id ?? null) === i.replaces) return refusal("act_no_change", { what: "That file" });
  const old = i.replaces ? fileRow(db, { rfp_id: i.rfp_id, package_item_id: i.replaces }) : undefined;
  const was = row.supersedes_package_item_id ? fileRow(db, { rfp_id: i.rfp_id, package_item_id: row.supersedes_package_item_id }) : undefined;
  const name = (f: typeof row) => quoted(f.original_filename ?? f.normalized_display_name);
  return {
    says: old ? `Say ${name(row)} replaces ${name(old)}: Signet stops reading and filling ${name(old)}, which stays listed` : `Say ${name(row)} replaces no earlier file${was ? `, so ${name(was)} is read again` : ""}`,
    shows: { file: row.original_filename ?? row.normalized_display_name, replaces: old ? (old.original_filename ?? old.normalized_display_name) : null, before: was ? (was.original_filename ?? was.normalized_display_name) : null },
    versions: { [`package_items:${row.package_item_id}`]: digest(row.supersedes_package_item_id ?? null, old?.package_item_id ?? null) },
    from: "buyer_file",
  };
}

/** Undo of adding files, as the card and the page read it. */
function removePreview(db: Db, i: { rfp_id: string; batch: string }): Preview {
  const p = removeFilesPreview(db, i);
  if (!p.ok) return nope(p.message);
  const { files, rows, kept } = p.plan;
  const names = files.map((f) => quoted(f.original_filename ?? f.normalized_display_name));
  return {
    says: `Remove ${names.join(", ")} from the files${rows.length ? ` with ${count(rows.length, "question")} that came only from ${files.length === 1 ? "it" : "them"}` : ""}${kept.length ? `; ${count(kept.length, "question")} with work on ${kept.length === 1 ? "it stays" : "them stay"}` : ""}`,
    shows: { files: files.map((f) => f.original_filename ?? f.normalized_display_name), questions: rows.map((r) => r.label), stays: kept.map((k) => k.label) },
    versions: Object.fromEntries(files.map((f) => [`package_items:${f.package_item_id}`, digest(f.removed_at ?? null, f.supersedes_package_item_id ?? null)] as const)),
    from: "buyer_file",
  };
}

function inventoryPreview(db: Db, i: { rfp_id: string }): Preview {
  const files = db.select({ id: package_items.package_item_id }).from(package_items).where(onPackage(i.rfp_id)).all();
  if (!files.length) return nope("This RFP has no files to read yet. Add them on Files and checks.");
  const job = latestStepJob(db, i.rfp_id, "inventory");
  if (isJobLive(job)) return refusal("step_running", { step: "The inventory" });
  return {
    says: `Read the RFP's ${count(files.length, "file")} and type each one`,
    shows: { files: files.length },
    versions: { [`package_items:${i.rfp_id}`]: digest(files.map((f) => f.id).sort(), job?.job_id ?? null) },
  };
}

type AddendumInput = { rfp_id: string; package_item_id: string; apply_dates: AddendumDate["field"][]; send_back: string[]; add: string[]; reopen: string[] };

/** The new questions a caller ticks, by the reader's key (the page) or by their number as Files and checks lists them (Ask). */
function addKeys(db: Db, i: AddendumInput): string[] {
  const proposed = addendumAdditions(db, i.rfp_id, i.package_item_id);
  return [...new Set(i.add.flatMap((a) => proposed.filter((p) => p.key === a || (p.source_label && p.source_label === a)).map((p) => p.key)))];
}

function addendumPreview(db: Db, i: AddendumInput): Preview {
  const impact = impactOf(db, i.rfp_id, i.package_item_id);
  if (!impact) return nope("That addendum is not in this RFP's files. Read Files and checks again, under addenda_to_check, for its id.");
  const dates = impact.dates.filter((d) => i.apply_dates.includes(d.field));
  const back = impact.mentions.filter((m) => m.response_item_id && m.answer_status !== "needs_source" && i.send_back.includes(m.requirement_id));
  const add = addKeys(db, i);
  const reopen = impact.rechecks.filter((r) => i.reopen.includes(r.requirement_id));
  const parts = [
    dates.length ? `move ${dates.map((d) => `the ${ADDENDUM_DATE_WORDS[d.field]} to ${d.proposed}`).join(" and ")}` : "",
    back.length ? `send ${count(back.length, "answer")} back for another look (${back.map((m) => m.label).join(", ")})` : "",
    add.length ? `add ${count(add.length, "question")}` : "",
    reopen.length ? `reopen ${count(reopen.length, "instruction")} on the list of mandatory requirements` : "",
  ].filter(Boolean);
  return {
    says: `Mark ${quoted(impact.name)} checked${parts.length ? `, and ${parts.join(", ")}` : ", changing nothing else"}`,
    shows: { file: impact.name, dates: dates.map((d) => ({ field: d.field, from: d.current, to: d.proposed })), send_back: back.map((m) => m.label), add: add.length, reopen: reopen.map((r) => r.label) },
    versions: { [`package_items:${impact.package_item_id}`]: digest(impact.dates, impact.mentions.map((m) => [m.requirement_id, m.response_item_id, m.answer_status]), impact.added.map((p) => p.key), impact.rechecks.map((r) => r.requirement_id)) },
    from: "buyer_file",
  };
}

/**
 * The Triage attestation on Ask's always-human card, offered as Files and checks offers it, once the RFP
 * has files, first or again (a new row beside the earlier ones). Every field is the person's and the card fills none in. The
 * page states the RFP's submission method and the person may change it: the card marks it suggested. Like the page, the card
 * asks for the portal only while the method is one; the page also prefills the portal and the last record's answers, which
 * the card leaves to the person.
 */
function attestPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return refusal("act_rfp_missing");
  const files = db.select({ id: package_items.package_item_id }).from(package_items).where(onPackage(i.rfp_id)).all();
  // Nothing to check until the files are in.
  if (!files.length) return nope("Add the RFP's files first, then confirm the Triage checks on Files and checks.");
  const defaults = triageDefaults(db, i.rfp_id);
  const checklist = latestChecklist(db, i.rfp_id);
  const attested = attestedOf(db, i.rfp_id, checklist);
  return {
    says: `Record the Triage checks on ${rfpShortName(rfp)}${attested ? " again, beside the earlier record," : ""} under your name`,
    shows: { files: defaults.files, submitted_by: defaults.methods.map((m) => label(m)), portal: defaults.portal, attested: attested?.at ?? null },
    versions: {
      [`portal_checklists:${i.rfp_id}`]: digest(checklist?.portal_checklist_id ?? null, attested?.at ?? null),
      [`submission_method:${i.rfp_id}`]: digest(rfp.submission_method),
      [`package_items:${i.rfp_id}`]: digest(files.map((f) => f.id).sort()),
    },
    offers: {
      submission_method: { suggested: defaults.methods.length === 1 ? defaults.methods[0] : null },
      ...(defaults.portal ? {} : { portal_name: { asked: false }, portal_url: { asked: false } }),
    },
  };
}

const checkKeys = (["draft", "review", "submit"] as const).flatMap((s) => STAGE_CHECKS[s].map((c) => c.key));

/**
 * D-151: one of a stage's checks, named by its label, offered as the stage's card offers its Done: a check of that
 * stage, not yet on the record, and one that applies. A Triage check is recorded with the attestation, never here.
 */
function stageCheckPreview(db: Db, i: { rfp_id: string; stage: Exclude<CheckStage, "triage">; key: string }): Preview {
  const rfp = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return refusal("act_rfp_missing");
  const check = stageStatus(db, i.rfp_id, i.stage).checks.find((c) => c.key === i.key);
  if (!check) {
    const other = (Object.keys(STAGE_CHECKS) as CheckStage[]).find((s) => STAGE_CHECKS[s].some((c) => c.key === i.key));
    if (other === "triage") return nope("The Triage checks are recorded with the attestation on Triage › Files and checks.");
    if (other) return nope(`That check is one of the ${STAGE_NAME[other]} checks, not the ${STAGE_NAME[i.stage]} ones.`);
    return nope(`There is no ${STAGE_NAME[i.stage]} check by that key. Its checks are ${STAGE_CHECKS[i.stage].map((c) => `${c.key} (${c.label})`).join(", ")}.`);
  }
  if (check.not_applicable) return nope(`${check.label} does not apply: this RFP is not submitted through a portal.`);
  if (check.done) return nope(`${check.label} is already on the record${check.by ? `, confirmed by ${actorName(check.by)}` : ""}.`);
  return {
    says: `Confirm the ${STAGE_NAME[i.stage]} check ${quoted(check.label)} on ${rfp.name}, under your name`,
    shows: { stage: STAGE_NAME[i.stage], check: check.label },
    versions: { [`stage_checks:${i.rfp_id}`]: digest(i.stage, check.key, check.done, check.not_applicable) },
  };
}

export const PACKAGE_ACTIONS = {
  /** D-151. The Triage attestation: the record of what the portal held. A person's word. */
  package_attest: defineAction({
    name: "package_attest",
    title: "Attest the Triage checks",
    describe: "Records a person's attestation of what the buyer's portal held: the portal, the downloadable files, the gaps and blockers.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      portal_name: z.string().nullable(),
      portal_url: z.string().nullable(),
      downloadable_files_checked: z.boolean(),
      known_gaps: z.array(z.string()),
      access_blockers: z.array(z.string()),
      note: z.string(),
      // Left out (a card's method left unpicked) or null keeps the method the RFP has.
      submission_method: z.enum(SUBMISSION_METHOD).nullish(),
    }),
    // Everything the attestation says is the person's, in the order and words of the page's form.
    person: [
      { name: "submission_method", label: "How it is submitted", kind: "choice", options: SUBMISSION_METHOD.map((m) => ({ value: m, label: label(m) })) },
      { name: "portal_name", label: "Portal name", kind: "line" },
      { name: "portal_url", label: "Portal link", kind: "line" },
      { name: "downloadable_files_checked", label: "Downloadable files reviewed", kind: "check" },
      { name: "note", label: "What you found", kind: "line" },
      { name: "known_gaps", label: "Known gaps, one per line", kind: "lines" },
      { name: "access_blockers", label: "Access blockers, one per line", kind: "lines" },
    ],
    preview: (i, { db }) => attestPreview(db, i),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said & { nextHref?: string }> => {
      try {
        const result = await attestPackage(
          db,
          i.rfp_id,
          {
            portal_name: i.portal_name || null,
            portal_url: i.portal_url || null,
            downloadable_files_checked: i.downloadable_files_checked,
            known_gaps: i.known_gaps,
            access_blockers: i.access_blockers,
            notes: { downloadable_files_checked: i.note },
            submission_method: i.submission_method ? [i.submission_method as SubmissionMethod] : null,
          },
          principal.actor_id,
          { correlation_id: principal.correlation_id },
        );
        // A package that came in before D-151 and was never read starts reading now.
        continueChain(db, await gatewayOf(gateway), i.rfp_id, "attested");
        const where = afterTriage(db, i.rfp_id);
        const state = result.state === "complete_attested" ? "" : ` The package is ${label(result.state).toLowerCase()}.`;
        return { ok: true, message: `Triage checks recorded.${state} ${where.next}`.trim(), ...(where.href ? { nextHref: where.href } : {}) };
      } catch (err) {
        return { ok: false, message: `The attestation was not recorded: ${(err as Error).message}` };
      }
    },
  }),

  /** D-151. A person confirms one Draft, Review or Submit check where that stage's work happens. */
  stage_checks_confirm: defineAction({
    name: "stage_checks_confirm",
    title: "Confirm a stage's check",
    describe: "Records a person's word that one Draft, Review or Submit check is done, with an optional note.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      stage: z.enum(["draft", "review", "submit"], { error: "Choose a stage." }).describe("The check's stage, as the list it is on gives it: Final QA's portal_checks (draft or review), or the Checklist's submit_checks."),
      key: z.string().describe(`The check's key, from the same list: one of ${checkKeys.join(", ")}.`),
      note: z.string(),
    }),
    // What they found is the person's own line beside the check's Done, and may stay empty.
    person: [{ name: "note", label: "What you found", kind: "line" }],
    preview: (i, { db }) => stageCheckPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = confirmStageChecks(db, { rfp_id: i.rfp_id, stage: i.stage as CheckStage, keys: [i.key], notes: { [i.key]: i.note }, actor_id: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      const what = STAGE_CHECKS[i.stage].find((c) => c.key === i.key)?.label.split(":")[0] ?? "Check";
      return { ok: true, message: r.status.met ? `${what} recorded. The ${STAGE_NAME[i.stage]} checks are done.` : `${what} recorded.` };
    },
  }),

  /** Says how the RFP is submitted, from the stage checks card; email or hard copy turns the portal checks off. */
  package_set_method: defineAction({
    name: "package_set_method",
    title: "Say how the RFP is submitted",
    describe: "Sets how the RFP is submitted; anything but a portal turns the portal checks off.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, method: z.enum(SUBMISSION_METHOD, { error: `Pick how this is submitted: one of ${SUBMISSION_METHOD.join(", ")}.` }) }),
    preview: (i, { db }) => {
      const rfp = db.select({ methods: rfp_opportunities.submission_method }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
      if (!rfp) return refusal("act_rfp_missing");
      if (rfp.methods.length === 1 && rfp.methods[0] === i.method) return refusal("act_no_change", { what: "How the RFP is submitted" });
      return {
        says: `Say the RFP is submitted by ${label(i.method).toLowerCase()}`,
        shows: { before: rfp.methods, after: [i.method] },
        versions: { [`rfp_method:${i.rfp_id}`]: digest(rfp.methods) },
      };
    },
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => setSubmissionMethod(db, { rfp_id: i.rfp_id, method: i.method, actor_id: principal.actor_id }),
  }),

  /** D-151. A suspected-missing item is handled: off the list, kept on the record. */
  package_missing_handle: defineAction({
    name: "package_missing_handle",
    title: "Mark a missing item handled",
    describe: "Takes an item off the Suspected missing list once it is found, asked for or not needed, with a note on which.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      item: z.string().min(1).describe("The item as Files and checks lists it under suspected_missing."),
      note: z.string().nullish().describe("What was done about it (found, asked for, or not needed), or null for no note."),
    }),
    preview: (i, { db }) => {
      const p = missingPreview(db, i, "handle");
      if ("ok" in p) return p;
      return { says: `Mark ${missingSays(p.item)} handled`, shows: { item: p.item, note: i.note ?? null }, versions: { [`missing:${i.rfp_id}`]: itemVersion(db, i.rfp_id, p.item) }, from: "buyer_file" };
    },
    run: (i, { db, principal }): Said => {
      const p = missingPreview(db, i, "handle");
      if ("ok" in p) return p;
      return handleMissing(db, { rfp_id: i.rfp_id, item: p.item, note: i.note ?? null, actor_id: principal.actor_id });
    },
  }),

  /** Undo of a handled item, by its button: back on the Suspected missing list. */
  package_missing_reopen: defineAction({
    name: "package_missing_reopen",
    title: "Put a missing item back on the list",
    describe: "Puts a handled item back on the Suspected missing list.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, item: z.string().min(1).describe("The item as Files and checks lists it under handled_missing.") }),
    preview: (i, { db }) => {
      const p = missingPreview(db, i, "reopen");
      if ("ok" in p) return p;
      return { says: `Put ${missingSays(p.item)} back on the Suspected missing list`, shows: { item: p.item }, versions: { [`missing:${i.rfp_id}`]: itemVersion(db, i.rfp_id, p.item) }, from: "buyer_file" };
    },
    run: (i, { db, principal }): Said => {
      const p = missingPreview(db, i, "reopen");
      if ("ok" in p) return p;
      return reopenMissing(db, { rfp_id: i.rfp_id, item: p.item, actor_id: principal.actor_id });
    },
  }),

  /** A person corrects the inventory's type, version, Required or Read on one file. The inventory leaves a corrected field alone. */
  package_file_correct: defineAction({
    name: "package_file_correct",
    title: "Correct a file's details",
    describe: "Corrects one file's type, version, whether it is required or read for requirements, or sets it as background; a field left out stays as it is.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      package_item_id,
      document_type: z.string().nullish().describe(`The file's type: one of ${SETTABLE_TYPES.join(", ")}, or null to keep it. ${SETTABLE_KINDS.join(", ")} make it background: never read for requirements, though Ask can read and cite it.`),
      round: z.number().int().nullish().describe("The year of an earlier round (2023), or null to keep it."),
      version_status: z.string().nullish().describe(`The file's version: one of ${VERSION_STATUS.join(", ")}, or null to keep it.`),
      required_for_response: z.boolean().nullish().describe("Whether the response must answer or return this file, or null to keep it."),
      requirements_source: z.boolean().nullish().describe("Whether its requirements are read (Read for requirements), or null to keep it."),
      to_signet: z.boolean().nullish().describe("Let Signet decide: the file goes back to what the inventory gave it, Signet decides from its type whether it is read, and the next inventory may type it again. The other fields are ignored. True to hand it back, or null for the correction the other fields describe."),
    }),
    preview: (i, { db }) => (i.to_signet ? signetPreview(db, i) : correctPreview(db, i)),
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: async (i, { db, principal }): Promise<Said> => {
      if (i.to_signet) {
        const p = signetPreview(db, i);
        if ("ok" in p) return p;
        return correctPackageItem(db, { rfp_id: i.rfp_id, package_item_id: i.package_item_id, actor_id: principal.actor_id, document_type: "", version_status: "", required_for_response: false, to_signet: true });
      }
      const p = correctPreview(db, i);
      if ("ok" in p) return p;
      const row = fileRow(db, i)!;
      const next = corrected(row, i);
      const done = correctPackageItem(db, { rfp_id: i.rfp_id, package_item_id: i.package_item_id, actor_id: principal.actor_id, ...next, requirements_source: next.requirements_source ?? undefined, round: i.round ?? undefined });
      // D-283: a file no longer kept without reading is read now, as it would have been when added.
      const name = row.original_filename ?? row.normalized_display_name;
      if (!done.ok || row.document_type !== KEEP_UNREAD || next.document_type === KEEP_UNREAD || row.text_extracted_at || !READABLE.test(name)) return done;
      try {
        await extractText(db, row.package_item_id, { correlation_id: crypto.randomUUID(), actor_type: "system" });
        return { ...done, message: `${done.message} Signet read it.` };
      } catch {
        return { ...done, message: `${done.message} Its text could not be read.` };
      }
    },
  }),

  /**
   * D-524. A person says a file replaces an earlier one of another name (a buyer's "v3" for its "v2"),
   * or that it replaces none. The earlier file stays listed but is no longer read or filled.
   */
  package_file_replaces: defineAction({
    name: "package_file_replaces",
    title: "Set what a new version replaces",
    describe: "Says a file is the buyer's new version of an earlier one, which stays listed but is no longer read or filled.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      package_item_id: package_item_id.describe("The new file's id, from Files and checks."),
      replaces: z.string().min(1).nullable().describe("The earlier file's id, from Files and checks, or null when it replaces no file."),
    }),
    preview: (i, { db }) => replacesPreview(db, i),
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: (i, { db, principal }): Said => {
      const p = replacesPreview(db, i);
      if ("ok" in p) return p;
      return setReplaces(db, { ...i, by: { actor_type: principal.via === "mcp" ? "integration" : "user", actor_id: principal.actor_id, correlation_id: principal.correlation_id, via: principal.via } });
    },
  }),

  /**
   * Undo of adding files. Every file one Add files act brought in comes off the package, with the questions that
   * came only from them; a question with work on it stays and is named. Nothing is deleted, so Undo puts it back.
   */
  package_files_remove: defineAction({
    name: "package_files_remove",
    title: "Undo adding files",
    // The Undo on the Add files result: nobody asks for it by name. package_add_files stays on UNDO_GAPS: Ask's Undo this turn
    // does not take back files Ask added (D-652).
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    preview: (i, { db }) => removePreview(db, i),
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: (i, { db, principal }): Said => removeFiles(db, principal, i),
  }),

  /** The toast's Undo of Undo adding files, and of that Undo. */
  package_files_remove_undo: defineAction({
    name: "package_files_remove_undo",
    title: "Undo removing the added files",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: (i, { db, principal }): Said => undoFilesBatch(db, principal, i),
  }),

  /** AI-TASK-002 over the files already stored, as a background job (D-067). Charged to whoever starts it. */
  package_inventory: defineAction({
    name: "package_inventory",
    title: "Read the files",
    describe: "Reads and types the RFP's files in a background run; the reading of the RFP continues after it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => inventoryPreview(db, i),
    lasting: "Reading the files runs a model, charged to you, and types each file a person has not corrected.",
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "inventory", { actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /** D-032, D-130. A person has read an addendum against the questions: ticked dates move, ticked answers go back, ticked asks are added. */
  addendum_check: defineAction({
    name: "addendum_check",
    title: "Check an addendum",
    describe: "Marks an addendum checked, moving the dates, sending back the answers, adding the questions and reopening the instructions named.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      package_item_id,
      apply_dates: z.array(z.enum(ADDENDUM_DATE_FIELDS)).describe("The dates the addendum moves to take, from its dates."),
      send_back: z.array(z.string()).describe("The requirement ids of the answers to send back for another look, from its mentions."),
      add: z.array(z.string()).describe("The labels of the new questions to add, from its asks_new."),
      reopen: z.array(z.string()).describe("The requirement ids of the instructions to reopen, from its rechecks."),
    }),
    preview: (i, { db }) => addendumPreview(db, i),
    lasting: "The dates move, the answers go back for another look and the questions are added, and the file stops asking to be checked.",
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said =>
      checkAddendum(db, { rfp_id: i.rfp_id, package_item_id: i.package_item_id, actor_id: principal.actor_id, apply_dates: i.apply_dates, send_back: i.send_back, add: addKeys(db, i), reopen: i.reopen }),
  }),
};
