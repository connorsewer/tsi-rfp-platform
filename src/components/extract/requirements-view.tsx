"use client";

import { isTitlePair } from "@/lib/extract/title-split";
import { joinNames, ownWords, VERDICT_LABEL } from "@/lib/review/verdict-words";
import { Ellipsis, ListChecks, Paperclip } from "lucide-react";
import { ProposeFact } from "@/components/extract/propose-fact";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, useTransition, type MouseEvent, type PointerEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { bareName, chipName } from "@/lib/format/file-name";
import { usePhone } from "@/components/tsi/use-phone";
import { activatable, typingIn } from "@/components/library/keys";
import { useKeys } from "@/components/shell/keymap";
import { SuggestedPassesDisclosure, type GateRow, type SuggestedActs } from "./suggested-passes";
import { CitationList, Dock, RowLink, type DockStep } from "@/components/package/dock";
import { formatDateTime } from "@/components/rfp/dates";
import { monthDay } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode, type GovFamily } from "@/components/tsi/governance-map";
import { EmptyState } from "@/components/tsi/empty-state";
import { IdentityTag } from "@/components/tsi/identity-tag";
import { requirementKindHue } from "@/lib/design/identity";
import { Segmented } from "@/components/tsi/sub-nav";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { MANDATORY_LEVEL } from "@/lib/domain/enums";
import { GATEABLE_KINDS } from "@/lib/extract/gateable";
import type { ArtifactView, GateExpert, RequirementView, RequirementsData } from "@/lib/extract/requirements-view";
import { FindField, ListToolbar, MoreOnly } from "@/components/tsi/list-toolbar";
import { MatrixInMore } from "@/components/matrix/matrix-in-more";
import { RowTick } from "./row-tick";
import { fadeMask, useTabStrip } from "@/components/rfp/use-tab-strip";
import { byExpert, CHECKS, expertKey, GATE_FILTERS, gateOrigin, isGate, NO_FILE, NO_FILE_WORDS, notSent, NO_OWNER, PLAN_VIEW_WORDS, PLAN_VIEWS, planCounts, planPreset, planViewOf, rowMatches, type GateFilter, type PlanView } from "@/lib/extract/row-filter";
import { Table, TableBody, TableCell, TableGapRow, TableGroupRow, TableHead, TableHeader, TableNorm, TableRow, usualOf } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { Tip } from "@/components/tsi/tip";
import { ROLE } from "@/lib/design/roles";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ArtifactRow } from "./artifact-row";
import type { FormReminder } from "./form-work";
import { STATE_ORDER } from "@/lib/forms/form-states";
import { CheckCoverageInMore, LibraryMark, LibraryDetail } from "./library-coverage";
import { count } from "@/lib/format/count";
import { COVERAGE_LEVELS, COVERAGE_WORDS } from "@/lib/library/coverage-words";
import { GateForm } from "./gate-form";
import { gateFormProps } from "@/lib/extract/gate-choices";
import { formFields, type FormField } from "@/lib/extract/form-fields";
import { AddArtifact, AssignPickedTo, JoinWithNext, MakeGate, MarkPicked, PickedMore, RemoveRequirement, RequirementDialog, SplitRow, TakeOffGate } from "./requirement-edit";
import { OwnerPicker } from "@/components/library/detail/owner-picker";
import { Avatar } from "@/components/tsi/avatar";
import { ConfirmPlaces, PlaceLine, PlaceMark, PlacePicked } from "./answer-place";
import { DESTINATION_WORDS, placeInSentence, placeShows, usualPlace } from "@/lib/extract/destination-words";
import { PrintLine, PrintMark } from "./heading-print";
import { AnswerOnlyMark, QuestionPrintLine } from "./question-print";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { ReadTheRfpAgain } from "./read-the-rfp-again";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { SendGatesToExperts, type AskableGate, type DepartmentSendAct, type GateAskAct } from "./gate-ask";
import { gateGroup, gateGroupWords, groupWordsFrom, suggestedGroup } from "@/lib/extract/expert-groups";
import { GatesFor } from "./gates-for";
import { FileLists } from "./file-lists";
import { ExportGates, type GatesExportActs } from "./gates-export";
import { LeftOffList, leftOffCount, RemovedRows, removedCount } from "./off-list-views";
import { SendToExpert, type SendAct, type SendTarget } from "./send-to-expert";
import { type ExpertDepartment, ExpertForPicked, type ExpertPerson, ExpertPicker, ExpertPopover, expertLabel, expertValue } from "./expert-picker";
import { ClosedReviewsInMore, SentToExperts, type SentDocument } from "./sent-to-experts";
import type { SendTargets } from "@/lib/review/expert-document-targets";
import { ScanLegend, ScannedWords, WordsCheck } from "./scanned-words";
import { PassageCrop, SourcePane } from "./source-pane";
import type { Paint } from "./pdf-page";
import { Checkbox } from "@/components/ui/checkbox";
import { ChoiceOfLine, GateChoicesLine, type OneGateAct, type SeparateAct } from "./one-gate";
import { choiceWords } from "@/lib/extract/choice-words";
import { useZone } from "@/components/shell/zone";
import { WhoCan } from "@/components/shell/who-can";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { obligationPhrase, readsAsLeadIn } from "@/lib/extract/obligation";
import { RfpWords } from "@/components/tsi/rich-text";
import { rowsAsWords } from "@/lib/text/rich";
import { useSteady, useSteadyActs, useSteadyRows } from "@/components/tsi/use-steady";
import { useRowWindow } from "@/components/ui/use-row-window";

const VIEWS = ["all", "gates", "twice", "artifacts", "removed", "left_off"] as const;
/** D-376: the views' names; the two views off the list were folds under each file. */
const VIEW_WORDS: Record<(typeof VIEWS)[number], string> = { all: "All", gates: "Gates", twice: "Listed twice", artifacts: "Forms and exhibits", removed: "Removed rows", left_off: "Left off the list" };
const NO_DEPARTMENTS: ExpertDepartment[] = [];
/** D-523: what Show can hold: a Plan view, or one of the views off the rows (Gates, Forms and exhibits, Removed rows, Left off). */
type ShowValue = PlanView | Exclude<(typeof VIEWS)[number], "all">;
const NO_PEOPLE: OwnerPerson[] = [];
const BOX = "size-3.5 cursor-pointer after:hidden focus-visible:opacity-100 [&_svg]:size-3";

type Act = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
type OwnerPerson = { id: string; name: string; department: string | null };
export interface EditActs {
  add: Act;
  save: Act;
  remove: Act;
  /** D-352: a removed row put back, from the note under its file and the Remove toast's Undo. */
  restore?: (rfp_id: string, requirement_id: string) => Promise<GateActionResult>;
  addArtifact: Act;
  /** Several rows' kind at once, and (D-587) its toast's Undo by the press's id. */
  kinds: Act;
  unmarkKinds?: (rfp_id: string, batch: string) => Promise<GateActionResult>;
  /** D-306: How required on the picked rows. */
  levels?: Act;
  /** D-578: Category on the picked rows. */
  categories?: Act;
  /** D-174: the row below joined into this one. */
  join: Act;
  /** D-262: one row cut in two at a word, in its own words. */
  split?: Act;
  unsplit?: (rfp_id: string, batch: string) => Promise<GateActionResult>;
  /** D-282: a run of picked rows made one, and its toast's Undo. */
  joinRows?: Act;
  unjoinRows?: (rfp_id: string, batch: string) => Promise<GateActionResult>;
  /** D-402: picked "Select one" gates made one gate, and made separate again. */
  oneGate?: OneGateAct;
  separateGates?: SeparateAct;
  moveRows?: Act;
  /** D-582: the Move dialog's line before the press. */
  previewMove?: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
  /** D-349: a passage left off the list as a page number or header, put on it as a boilerplate row. */
  addPassage?: Act;
  unmoveRows?: (rfp_id: string, batch: string) => Promise<GateActionResult>;
  /** D-194 3e: a fact proposed on a gate unmet for lack of TSI evidence. */
  propose?: Act;
  /** Read the requirements again, replacing the rows nobody has worked on. */
  reread: (rfp_id: string, anyway?: boolean) => Promise<GateActionResult & { anyway?: boolean }>;
  /** D-205: one writer for a question or the questions picked; an empty `owner_id` clears it. */
  owner: Act;
  /** D-509: the expert for a row or the rows picked: `expert` is "person:<id>", "department:<id>" or "none". */
  expert?: Act;
  /** D-532: where the picked headings' and questions' answers go, and its toast's Undo. */
  placeRows?: Act;
  unplaceRows?: (rfp_id: string, batch: string) => Promise<GateActionResult>;
  /** D-523: rows ticked as worked through, or the tick taken off. */
  check?: Act;
  /** D-209: a question or an instruction made a gate, and a person-made gate taken off. D-578: a gate's category is the row's; nothing changes it here. */
  markGate?: Act;
  unmarkGate?: Act;
  /** D-584: the group that answers the picked gates. */
  setGroup?: Act;
  /** D-584: the Undo on Change department's toast, the whole press at once. */
  unsetGroup?: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }>;
  /** D-235: open gates to the experts who own their rows, one link per person. */
  askExperts?: GateAskAct;
  /** D-409: open gates to a whole department. */
  sendDepartment?: DepartmentSendAct;
  /** D-243: where a heading's questions or one question go, and the suggestions confirmed. */
  place?: Act;
  confirmPlaces?: Act;
  /** D-248: read where the RFP's instructions say answers go. */
  readPlaces?: Act;
  unreadPlaces?: Act;
  unconfirmPlaces?: Act;
  /** D-261: how a heading prints in the Word response. */
  printHeading?: Act;
  printQuestion?: Act;
}
const TEAM_PLAN_VIEWS: ReadonlySet<PlanView> = new Set(["expert", "no_writer"]);

const KINDS = ["question", "instruction", "lead_in", "boilerplate", "heading"] as const;

/**
 * D-297: the Gate filter. Signet's suggestions, the gates a person made, the suggestions a person took off
 * (recorded Not a gate), and the rows with no gate at all. With Kind and How required, "No gate" lists the
 * likely gates nobody made.
 */
const GATE_FILTER_WORDS: Record<GateFilter, string> = { signet: "Signet suggested", person: "By a person", taken_off: "Removed as a gate", none: "No gate", not_sent: "Not sent yet" };

/** "Heading 2" for a heading, the kind's own word otherwise. */
const kindLabel = (r: Pick<RequirementView, "kind" | "heading_level">) => (r.kind === "heading" ? `Heading ${r.heading_level ?? 1}` : label(r.kind));

/** A response type in words: "Yes or no" reads as English where the plain label would say "Yes no". */
const responseWord = (v: string) => (v === "yes_no" ? "Yes or no" : label(v));

/** D-393: the Words filter, in plain words. Edit words and Ask's edit change the words; Split and Join keep the file's. */
const WORDS_VALUES = ["changed", "not_changed"] as const;
const WORDS_WORDS: Record<(typeof WORDS_VALUES)[number], string> = { changed: "Changed by a person", not_changed: "Not changed" };



const PARAMS = {
  filter: parseAsStringLiteral(VIEWS).withDefault("all"),
  kind: parseAsString,
  mandatory: parseAsString,
  q: parseAsString.withDefault(""),
  library: parseAsStringLiteral(COVERAGE_LEVELS),
  /** "differ": only the rows the two reads differ on. "words": only the scanned rows whose words wait on a check. */
  check: parseAsStringLiteral(CHECKS),
  /** One file's rows only: the file whose "to confirm" was pressed, or the file picked beside the list while it shows. */
  file: parseAsString,
  /** D-235: one owner's rows, or "none" for the rows with no owner. */
  owner: parseAsString,
  /** D-393: the rows whose words a person changed, or the rest. */
  words: parseAsStringLiteral(WORDS_VALUES),
  /** D-297: whose gate a row is, to check the calls both ways. */
  gate: parseAsStringLiteral(GATE_FILTERS),
  req: parseAsString,
  /** D-270: "Send to an expert…" open: "pick", or what it sends ("file:<id>", "heading:<id>"). */
  send: parseAsString,
  /** X-3: the row act its More menu picked, opened in the row's detail ("split", "join", "expert"). */
  act: parseAsStringLiteral(["split", "join", "expert"] as const),
  /** D-509: one expert's rows: "person:<id>", "department:<id>", "none", or "suggested" for rows nobody chose yet. */
  expert: parseAsString,
  /** D-523: "expert" draws the rows in groups by who each goes to (the Plan page's By expert). */
  group: parseAsStringLiteral(["expert"] as const),
};

/** D-270: what the Send to an expert dialog shows and does. Left out for a viewer, who sees only the list. */
export interface ExpertDocs {
  targets: SendTargets | null;
  docs: SentDocument[];
  send?: SendAct;
  close?: SendAct;
  newLink?: SendAct;
}

/** Under this many lines every row stays on the page, where the browser's own find reaches it. */
const WINDOW_ROWS_AFTER = 500;

/** One line of the table: a group's heading (By expert) or a row. */
type Line = { key: string; group: { key: string; label: string; rows: RequirementView[] } } | { key: string; row: RequirementView };

const sendTarget = (v: string | null): SendTarget | null =>
  v?.startsWith("file:") ? { package_item_id: v.slice(5) } : v?.startsWith("heading:") ? { heading_requirement_id: v.slice(8) } : null;



/** D-240: a row with no gate, or one recorded Not a gate, which Make a gate opens again. */
const canGate = (r: RequirementView) => !r.gate || r.gate.disposition === "not_a_gate";
const gateRow = (r: RequirementView) => ({ id: r.id, name: r.label, kind: r.kind, again: !!r.gate });


/**
 * D-235, D-271: the experts on an open gate, quietly in its row: "asked Neil Carter", "1 of 3 say we meet it",
 * and a "can't as written" said louder, since it comes back to the person who sent it.
 */
export function askedLine(gate: Pick<NonNullable<RequirementView["gate"]>, "experts" | "redirected">): { text: string; cannot: boolean } | null {
  const all = gate.experts;
  if (!all.length) return null;
  const cannot = all.filter((e) => e.verdict === "cannot");
  if (cannot.length) return { text: cannot.length === 1 ? `${cannot[0].name} says not as written` : `${cannot.length} say not as written`, cannot: true };
  // D-455: "not ours" comes back to the person who sent it, like a "cannot", with who the expert named.
  const notOurs = all.filter((e) => e.verdict === "not_ours");
  const meets = all.filter((e) => e.verdict === "meets").length;
  if (notOurs.length && gate.redirected) {
    const last = notOurs.at(-1)!;
    const said = notOurs.length === 1 ? `1 said not ours${last.answer?.trim() ? `: ${last.answer.trim()}` : ""}` : `${notOurs.length} said not ours`;
    return { text: meets ? `${meets} of ${all.length - notOurs.length} say we meet it · ${said}` : `${last.name}: not ours`, cannot: true };
  }
  // D-409: a department asked as a whole reads by its name: "with Finance", or "Finance is late" once its reply-by date passed.
  const late = all.filter((e) => e.department_id && !e.verdict && e.due_at && e.due_at < new Date().toISOString());
  if (late.length) return { text: `${late.map((e) => e.name).join(" and ")} ${late.length === 1 ? "is" : "are"} late`, cannot: false };
  if (!meets && all.some((e) => e.department_id) && all.every((e) => !e.verdict && e.status === "out")) return { text: `with ${joinNames(all.map((e) => e.name))}`, cannot: false };
  if (all.length > 1) return { text: meets ? `${meets} of ${all.length} say we meet it` : `asked ${all.length} experts`, cannot: false };
  const e = all[0];
  return { text: e.status === "answered" ? `${e.name} answered` : `asked ${e.name}`, cannot: false };
}

/** D-297: a person in a cell, by first name; the full name is the hover. */
const firstName = (name: string) => name.split(" ")[0] || name;

/**
 * D-297: who made an open gate, when a person did (a suggestion taken off names who took it off, in GateCell).
 * D-448: a decided gate names who decided it instead (DecidedBy), so "made by" never reads as the decision.
 */
function GateBy({ gate, className, dot = false }: { gate: NonNullable<RequirementView["gate"]>; className?: string; /** D-578: after "Not sent", a dot between the two. */ dot?: boolean }) {
  const who = gate.made_by?.name;
  if (!who) return null;
  return (
    <span className={cn("truncate text-meta text-tertiary", className)} title={`Gate made by ${who}`}>
      {dot && <span aria-hidden>· </span>}made by {firstName(who)}
    </span>
  );
}

/** D-448: "every expert asked" only while the experts who said "meets" are all of those asked about the gate. */
const everyoneSaid = (gate: NonNullable<RequirementView["gate"]>) => gate.deciders.length >= new Set(gate.experts.map((e) => e.department_id ?? e.person_id)).size;

/**
 * D-448: who decided a gate, beside its verdict: the person on the gate form, or every expert asked whose "meets"
 * passed it, by first name (a department by its name); three or more read "Danielle and 2 others". It wraps under
 * the verdict rather than cut a name; the hover, opened below so it never covers the verdict, says every name in full.
 */
export function DecidedBy({ gate, className }: { gate: NonNullable<RequirementView["gate"]>; className?: string }) {
  if (!gate.deciders.length) return null;
  const names = gate.deciders.map((d) => (d.department ? d.name : firstName(d.name)));
  const short = names.length > 2 ? `${names[0]} and ${names.length - 1} others` : joinNames(names);
  return (
    <Tip plain side="bottom" text={gate.by_experts ? `${everyoneSaid(gate) ? "Every expert asked said" : "Said"} TSI meets it: ${gate.decided_by}` : `Decided by ${gate.decided_by}`}>
      <span className={cn("min-w-0 whitespace-normal text-meta text-tertiary", className)}>decided by {short}</span>
    </Tip>
  );
}

/** D-448: in a gate's detail, who made it, the same words open or decided; only an open one still waits for a person. */
export function MadeGateLine({ gate, zone }: { gate: NonNullable<RequirementView["gate"]>; zone?: string }) {
  if (!gate.made_by) return null;
  return (
    <p className="max-w-measure text-table text-pretty">
      {gate.made_by.via === "owner" ? "Gate made when it was routed, by " : "Gate made by "}
      {gate.made_by.name}, {formatDateTime(gate.made_by.at, zone)}. Signet did not suggest it
      {gate.decided_by ? "." : <>, so it waits for a person&rsquo;s decision.</>}
    </p>
  );
}

type GroupWordsOf = { name: string; state: "chosen" | "archived" | "suggested" };

/**
 * D-584 (Design): the gate's group in the row's pane. "Department: Finance · chosen by a person, with the date · Change", or
 * "Department: IT, suggested by Signet · Choose", with Signet's reason under it once.
 */
function GroupLine({ rfpId, row, departments, zone, mark, setGroup, unsetGroup }: { rfpId: string; row: RequirementView; departments: ReadonlyArray<{ id: string; name: string; key?: string | null }>; zone: string; mark?: Act; setGroup?: Act; unsetGroup?: EditActs["unsetGroup"] }) {
  const gate = row.gate!;
  const keyOf = (id: string) => departments.find((d) => d.id === id)?.key;
  const g = gateGroupWords(row, groupWordsFrom(departments), keyOf);
  const choose = setGroup && mark ? (
    <GatesFor rfpId={rfpId} label={g.state === "suggested" ? "Choose" : "Change"} variant="ghost" gateable={[]} gated={[{ id: row.id, name: row.label, gate_id: gate.gate_id, group_id: gate.group?.department_id ?? null, removable: false }]} groups={departments.map((d) => ({ id: d.id, name: d.name }))} mark={mark} setGroup={setGroup} unsetGroup={unsetGroup} />
  ) : null;
  // D-584 (Design): "chosen by" sits on its own line, never after a separator dot, and says the date only (Activity has the time).
  const day = gate.group?.at ? new Date(gate.group.at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone }) : null;
  return (
    <div className="flex flex-col gap-0.5">
      <p className="flex max-w-measure flex-wrap items-baseline gap-x-1.5 text-table text-pretty">
        <span className="text-muted-foreground">Department:</span>
        {g.state === "suggested" ? <span className="text-muted-foreground">{g.name}, suggested by Signet</span> : <b className="font-semibold">{g.state === "archived" ? `${g.name} (archived)` : g.name}</b>}
        {choose}
      </p>
      {gate.group?.by && <p className="text-meta text-muted-foreground">Chosen by {gate.group.by}{day ? `, ${day}` : ""}</p>}
      {/* D-584: Signet's own words for a gate are a reason, never a category. */}
      {gate.signet_reason && <p className="max-w-measure text-meta text-muted-foreground text-pretty">Why Signet suggests it: {gate.signet_reason}.</p>}
    </div>
  );
}

/** D-584, D-618: a gate's department; Signet's suggestion carries the dashed tag (rule 2). */
function GroupWords({ group, wrap = false, tag = true }: { group: GroupWordsOf; /** On a phone the words wrap, so a long department name never widens the table. */ wrap?: boolean; tag?: boolean }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5 text-meta", group.state === "chosen" ? "text-foreground" : "text-muted-foreground")}>
      <span className={wrap ? "min-w-0 whitespace-normal break-words" : "truncate"}>{group.state === "archived" ? `${group.name} (archived)` : group.name}</span>
      {tag && group.state === "suggested" && <SuggestedTag className="shrink-0" />}
    </span>
  );
}

function GroupWord({ group, wrap = false }: { group: GroupWordsOf; wrap?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-meta">
      <span aria-hidden className="text-tertiary">·</span>
      <GroupWords group={group} wrap={wrap} />
    </span>
  );
}

/** D-578: "· Not sent", quiet, after a gate's Open: nobody has been asked about it yet. */
function NotSentWord() {
  return (
    <span className="flex shrink-0 items-baseline gap-1.5 text-meta text-tertiary">
      <span aria-hidden>·</span>
      <span>Not sent</span>
    </span>
  );
}

/** D-356: a gate that says only "Open · Not sent": nobody decided or made it, no expert is out, and it carries the usual suggestion. */
function plainOpen(gate: NonNullable<RequirementView["gate"]>, usualClass?: string): boolean {
  return gate.disposition === "unresolved" && !gate.decided_by && !gate.made_by && !askedLine(gate) && gate.classification === usualClass;
}

/** A settled gate carries its verdict hue. An open one is the column's normal, so it reads quiet and the suggestion carries the row. */
export function GateCell({ gate, narrow = false, usualClass, quiet = false, blank = false, group = null }: { gate: RequirementView["gate"]; narrow?: boolean; usualClass?: string; /** D-356, D-618: the norm line says "open and not sent", so a gate leaves those words out. */ quiet?: boolean; blank?: boolean; /** D-584: the gate's group, or Signet's suggestion, marked so. */ group?: GroupWordsOf | null }) {
  if (!gate) return null;
  // D-584 (Design): quiet means muted, not missing. A plain open gate in a quiet list says only its group.
  if (quiet && plainOpen(gate, usualClass))
    return group ? (
      <span className="flex min-w-0 items-center">
        <span className="sr-only">Open gate</span>
        <GroupWords group={group} />
      </span>
    ) : blank ? (
      <span className="sr-only">Open gate</span>
    ) : (
      <span className="text-meta text-muted-foreground">Open</span>
    );
  // A suggestion a person took off is no longer a gate, so it carries no verdict chip: the words say what happened and who.
  if (gate.disposition === "not_a_gate")
    return (
      <span className={cn("truncate text-muted-foreground", narrow && "text-meta")} title={gate.decided_by ? `Not a gate: removed as a gate by ${gate.decided_by}` : "Not a gate"}>
        {gate.decided_by ? `Removed by ${firstName(gate.decided_by)}` : "Not a gate"}
      </span>
    );
  if (gate.disposition !== "unresolved" || gate.decided_by) {
    const e = encode("gate_disposition", gate.disposition);
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        <GovernanceChip {...e} title={narrow ? `Gate: ${e.label}` : undefined} />
        {group && <GroupWord group={group} />}
        <DecidedBy gate={gate} className={narrow ? "max-sm:text-meta" : "@max-2xl:hidden"} />
      </span>
    );
  }
  // Under the label there is no Gate header above it, so it names itself.
  if (narrow)
    return (
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 whitespace-normal">
        {quiet && group ? (
          <GroupWords group={group} wrap />
        ) : (
          <>
            <span className="shrink-0 text-meta text-muted-foreground">Open gate</span>
            {group && <GroupWord group={group} wrap />}
          </>
        )}
        {/* D-578 (Design): on a phone "Not sent" is never the part cut off; who made the gate is in the row's pane. */}
        {notSent(gate) ? !quiet && <NotSentWord /> : <GateBy gate={gate} />}
      </span>
    );
  // The usual suggestion is said once in the count line; only a row that differs, or has an expert out, says more.
  // An expert who can't meet it comes first, then who made the gate, so a reviewer sees whose call it was.
  const asked = askedLine(gate);
  const told = asked?.cannot || !gate.made_by ? asked?.text : undefined;
  // The system's read is a suggestion, so it reads as one: the class, then the dashed "suggested" tag (DESIGN rule 2).
  const suggestion = !told && !gate.made_by && gate.classification !== usualClass ? encode("gate_classification", gate.classification).label : null;
  // D-618: under the norm line a cell leaves out "Open" and "Not sent". The department is never cut; the class wraps under it, and is the part cut.
  const tag = !suggestion;
  const lead = quiet ? (group ? <GroupWords group={group} tag={tag} wrap /> : <span className="text-muted-foreground">Open</span>) : (
    <>
      <span className="text-muted-foreground">Open</span>
      {group && (
        <span className="flex min-w-0 items-center gap-1.5 text-meta">
          <span aria-hidden className="text-tertiary">·</span>
          <GroupWords group={group} tag={tag} wrap />
        </span>
      )}
    </>
  );
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
      {lead}
      {notSent(gate) && !quiet && <NotSentWord />}
      {told ? (
        // D-578 (Design): an expert's "not as written" is their answer, said as quietly as "asked", never as a stop.
        <span className="flex min-w-0 items-baseline gap-1.5 text-meta text-tertiary @max-2xl:hidden">
          <span aria-hidden>·</span>
          <span className={cn("truncate", asked?.cannot && "text-muted-foreground")}>{told}</span>
        </span>
      ) : suggestion ? (
        <span className="flex min-w-0 items-center gap-1.5 self-center text-meta text-muted-foreground @max-2xl:hidden">
          <span aria-hidden className="text-tertiary">·</span>
          <span className="min-w-0 truncate">{suggestion}</span>
          <SuggestedTag />
        </span>
      ) : (
        <GateBy gate={gate} className="@max-2xl:hidden" dot />
      )}
    </span>
  );
}

const GOV_TEXT: Record<GovFamily, string> = {
  supports: "text-gov-supports",
  unverified: "text-gov-unverified",
  contradicts: "text-gov-contradicts",
  blocked: "text-gov-blocked",
  neutral: "text-foreground",
};

/**
 * package.md Requirements. The table fills the page; a row opens its detail docked under it,
 * so the evidence panel stays free for the citation. A gate row carries the disposition form.
 */
/** What the other read called a row that stays a question, as words in "the other as …". */
/** A kind in words, as a read gave it. */
const A_KIND: Record<string, string> = { question: "a question to answer", instruction: "an instruction", lead_in: "a lead-in", boilerplate: "boilerplate", heading: "a heading", furniture: "page numbers or headers" };

/**
 * D-286: a finger held on a row for half a second calls `onLong` with the row's `data-row`. Only touch counts (a
 * mouse has the boxes), a move of more than 8 px is a scroll, and the lift that ends a long press clicks nothing.
 */
function useLongPress(onLong: (id: string) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const latest = useRef(onLong);
  useLayoutEffect(() => {
    latest.current = onLong;
  });
  return useMemo(() => {
    const cancel = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    return {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        fired.current = false;
        const id = e.currentTarget.dataset.row;
        if (e.pointerType !== "touch" || !id) return;
        start.current = { x: e.clientX, y: e.clientY };
        cancel();
        timer.current = setTimeout(() => {
          fired.current = true;
          latest.current(id);
          // The finger's lift would still press whatever is under it now (the bar that just came up, or the row);
          // a lift whose default is prevented sends no mouse events and no click.
          const lift = (t: TouchEvent) => t.preventDefault();
          window.addEventListener("touchend", lift, { capture: true, once: true, passive: false });
          setTimeout(() => window.removeEventListener("touchend", lift, { capture: true }), 5000);
        }, 500);
      },
      onPointerMove: (e: PointerEvent) => {
        if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 8) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onContextMenu: (e: MouseEvent) => {
        if (timer.current || fired.current) e.preventDefault();
      },
    };
  }, []);
}

export function RequirementsView({
  rfpId,
  data: sent,
  actorId,
  actorName,
  record,
  suggestedActs,
  readCoverage,
  edit: sentEdit,
  confirm,
  confirmWords,
  gated = false,
  people: sentPeople = NO_PEOPLE,
  writers: sentWriters,
  emailOn = false,
  departments: sentDepartments,
  experts,
  matrix,
  gatesExport,
  formReminders,
}: {
  rfpId: string;
  data: RequirementsData;
  actorId: string;
  actorName: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  suggestedActs?: SuggestedActs;
  readCoverage?: (rfp_id: string) => Promise<GateActionResult>;
  /** Add, correct and remove questions and required artifacts. Left out for a viewer. */
  edit?: EditActs;
  /** D-196: a person's confirm of one file's list. Left out for a viewer. */
  confirm?: Act;
  /** A person's check of scanned rows' words against the page. Left out for a viewer. */
  confirmWords?: Act;
  /** D-196: Draft waits on confirmed lists on this RFP. */
  gated?: boolean;
  /** D-205: who an owner can be, the signed-in person first; empty for a viewer. */
  people?: OwnerPerson[];
  /** D-302: who a question's Writer can be, the writing team only, the signed-in person first. */
  writers?: OwnerPerson[];
  /** D-142: a link the app makes goes by email, so a button says "Email" rather than "Make". */
  emailOn?: boolean;
  /** D-409: the departments the send dialog offers first, with the key a gate's category suggests. */
  departments?: Array<{ id: string; name: string; key: string | null; members: number }>;
  experts?: ExpertDocs;
  /** D-298: whether the response carries a compliance matrix, and where; its switch is on Draft › Compliance matrix (D-332). */
  matrix?: { on: boolean; after: string | null; empty: boolean; canWrite: boolean };
  /** D-395: the gates out to experts as Excel, Word or text, on the Gates view. Left out for a viewer. */
  gatesExport?: GatesExportActs;
  /** D-412: Copy reminder's message for each expert who has a form out, as Today would copy it. */
  formReminders?: Record<string, FormReminder>;
}) {
  // A refresh after an act keeps each unchanged row's object, so only the rows the act changed draw again (PECO).
  const rows = useSteadyRows(sent.rows);
  const data = useMemo(() => ({ ...sent, rows }), [sent, rows]);
  // As the rows: the lists and acts the server sends again with each refresh keep their identity while they are the same.
  const edit = useSteadyActs(sentEdit);
  const people = useSteady(sentPeople);
  const writers = useSteady(sentWriters ?? sentPeople);
  const departments = useSteady(sentDepartments);
  const [p, setP] = useQueryStates(PARAMS, { history: "replace" });
  const team = useTeamFeatures();
  const findRef = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState<string | null>(p.req);
  // Rows picked for "Mark as". Only a writer sees the boxes.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // D-286: on a phone the boxes wait until picking starts (a long press on a row, or Select rows in More), and a tap then selects.
  const phone = usePhone();
  const [pickOn, setPickOn] = useState(false);
  const picking = pickOn || picked.size > 0;
  const stopPicking = () => {
    setPicked(new Set());
    setPickOn(false);
  };

  // A question a read listed twice for one answer cell: the view shows each copy beside the row it repeats, so a person can remove it.
  const twice = useMemo(() => new Set(data.rows.flatMap((r) => (r.twin_of ? [r.id, r.twin_of.requirement_id] : []))), [data.rows]);
  // The filters as the URL holds them now, for the list and for which Show view is lit.
  const facets = useMemo(() => ({ kind: p.kind, mandatory: p.mandatory, library: p.library, check: p.check, file: p.file, owner: p.owner, expert: team ? p.expert : null, words: p.words, gate: p.gate, q: p.q }), [p.kind, p.mandatory, p.library, p.check, p.file, p.owner, p.expert, p.words, p.gate, p.q, team]);
  // D-523: By expert draws the same rows in groups; each row keeps its place in the list inside its group.
  const groups = useMemo(() => {
    const shown = data.rows.filter((r) => (p.filter !== "twice" || twice.has(r.id)) && rowMatches(r, { ...facets, gates: p.filter === "gates" }, label));
    return team && p.group === "expert" && p.filter === "all" ? byExpert(shown, (r) => expertLabel(r.expert)) : [{ key: "", label: "", rows: shown }];
  }, [data.rows, twice, facets, p.filter, p.group, team]);
  const matches = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const groupStart = useMemo(() => new Map(p.group === "expert" && p.filter === "all" ? groups.flatMap((g) => (g.rows.length ? [[g.rows[0].id, g] as const] : [])) : []), [groups, p.group, p.filter]);
  // A group's heading before its first row, then the rows; a long list draws only the lines near the screen.
  const lines = useMemo(() => matches.flatMap((r): Line[] => { const g = groupStart.get(r.id); return g ? [{ key: `group:${g.key}`, group: g }, { key: r.id, row: r }] : [{ key: r.id, row: r }]; }), [matches, groupStart]);
  const lineOf = useMemo(() => new Map(lines.map((l, i) => [l.key, i] as const)), [lines]);
  const { bodyRef, windowed, indexes, padTop, padBottom, measure, reveal: revealLine } = useRowWindow({ count: lines.length, keyAt: (i) => lines[i]?.key ?? String(i), after: WINDOW_ROWS_AFTER });
  const reveal = (id: string) => revealLine(lineOf.get(id) ?? -1);
  // D-393: a row names its file where it differs from the row above it in the list shown, and on the first row; with
  // one file, or with the File filter set, no row does.
  const fileShown = useMemo(() => {
    const out = new Set<string>();
    if (p.file || data.reads.length + (data.rows.some((r) => !r.file) ? 1 : 0) < 2) return out;
    let above: string | null | undefined;
    for (const r of matches) {
      if (r.file !== above) out.add(r.id);
      above = r.file;
    }
    return out;
  }, [matches, p.file, data.reads, data.rows]);
  // Rows of one form question name their field first, or every one reads the same once cut to two lines (PECO).
  const fields = useMemo(() => formFields(data.rows), [data.rows]);
  const changedCount = useMemo(() => data.rows.filter((r) => r.kind !== "heading" && r.words).length, [data.rows]);
  // D-235: the people who own a row on this RFP, A to Z, for the Owner filter.
  const owners = useMemo(() => [...new Map(data.rows.flatMap((r) => (r.owner ? [[r.owner.id, r.owner.name] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1])), [data.rows]);
  const ownerName = (v: string) => (v === NO_OWNER ? "No writer yet" : (owners.find(([id]) => id === v)?.[1] ?? "Someone else"));
  // D-509: the experts on this RFP's rows, A to Z, then the rows nobody chose for yet; each with how many rows it holds.
  const expertFacet = useMemo(() => {
    const out = new Map<string, { label: string; n: number }>();
    for (const r of data.rows) {
      const k = expertKey(r);
      if (!k) continue;
      const e = out.get(k) ?? { label: k === "suggested" ? "Not chosen yet" : expertLabel(r.expert), n: 0 };
      out.set(k, { ...e, n: e.n + 1 });
    }
    return [...out.entries()].sort(([a, x], [b, y]) => (a === "suggested" ? 1 : b === "suggested" ? -1 : x.label.localeCompare(y.label)));
  }, [data.rows]);

  // D-205: of the rows picked, the ones that take an owner.
  const pickedRows = data.rows.filter((r) => picked.has(r.id) && OWNABLE_KINDS.includes(r.kind));
  // D-509: a writer is a question's; an expert is any row's that takes one.
  const pickedQuestions = pickedRows.filter((r) => r.kind === "question").map((r) => r.id);
  const pickedOwnable = pickedRows.map((r) => r.id);
  // D-532: of the rows picked, the headings and questions that take a place (a File upload question takes a file).
  const pickedPlaceable = data.rows.filter((r) => picked.has(r.id) && r.goes && r.goes.from !== "file");
  // D-302: once a question is in the pick, only the writing team can take it.
  // D-209: of the rows picked, the ones that can become a gate, in list order. D-240: a row recorded Not a gate can become one again.
  // D-235, D-302: of the rows picked, the open gates, each with the expert its subject area suggests. A person picks who is asked.
  // D-455: an instruction's "Who confirms we can comply" goes with it and is pre-picked first; a question's Writer never is.
  const departmentKey = useCallback((id: string) => departments?.find((d) => d.id === id)?.key, [departments]);
  const pickedAskable: AskableGate[] = data.rows.flatMap((r) => (picked.has(r.id) && r.gate && r.gate.disposition === "unresolved" && !r.gate.decided_by ? [{ id: r.id, name: r.label, expert: r.expert?.kind === "person" && r.expert.suggested ? { id: r.expert.id, name: r.expert.name, area: r.expert.area ?? "" } : null, confirms: r.expert?.kind === "person" && !r.expert.suggested ? { id: r.expert.id, name: r.expert.name } : null, out: r.gate.experts.filter((e) => e.status === "out").map((e) => e.person_id), department: r.gate.group && !r.gate.group.archived ? r.gate.group.department_id : r.expert?.kind === "department" ? r.expert.id : (departments?.find((d) => d.key === gateGroup(r, departmentKey))?.id ?? null) }] : []));
  // D-578: a department's key, for the export's groups.
  // D-402: the picked open gates, in the list's order, that "Make one gate…" can take; the server checks the rest.
  // D-584: the groups a gate can be (People's active departments) and, for each picked row, Signet's suggestion.
  const groupChoices = useMemo(() => (departments ?? []).map((d) => ({ id: d.id, name: d.name })), [departments]);
  const suggestionFor = useCallback((r: RequirementView) => {
    const key = suggestedGroup(r, departmentKey);
    const d = departments?.find((x) => x.key === key);
    return d ? { id: d.id, name: d.name } : null;
  }, [departments, departmentKey]);
  const pickedForGates = data.rows.filter((r) => picked.has(r.id));
  const gateableForMenu = pickedForGates.filter((r) => GATEABLE_KINDS.includes(r.kind) && canGate(r)).map((r) => ({ id: r.id, name: r.label, suggested: suggestionFor(r) }));
  const gatedForMenu = pickedForGates.flatMap((r) => (r.gate && isGate(r) ? [{ id: r.id, name: r.label, gate_id: r.gate.gate_id, group_id: r.gate.group?.department_id ?? null, removable: r.gate.removable }] : []));
  const pickedOpenGates = data.rows.flatMap((r) => (picked.has(r.id) && r.gate && r.gate.disposition !== "not_a_gate" ? [{ id: r.id, name: r.label, text: r.text }] : []));
  const pickedShown = matches.reduce((n, r) => n + (picked.has(r.id) ? 1 : 0), 0);
  // The last row picked one at a time, where a Shift press runs from.
  const anchor = useRef<string | null>(null);
  const togglePick = (id: string) => {
    anchor.current = id;
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  // Shift on a list box picks the run from the last box pressed, as on the RFP's page: every row the list shows between
  // the two takes the pressed row's new state (Nikki, 11-04: Shift on #195 after #186 picked only the two).
  const pickInList = (id: string, run: boolean) => {
    const order = matches.map((r) => r.id);
    const [from, to] = [anchor.current ? order.indexOf(anchor.current) : -1, order.indexOf(id)];
    if (!run || from < 0 || to < 0 || from === to) return togglePick(id);
    const ids = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    anchor.current = id;
    setPicked((prev) => {
      const next = new Set(prev);
      const on = !prev.has(id);
      for (const x of ids) {
        if (on) next.add(x);
        else next.delete(x);
      }
      return next;
    });
  };
  const longPress = useLongPress((id) => {
    setPickOn(true);
    togglePick(id);
  });
  /** Picking on the RFP's page: one row, a run in the list's order from the last one picked, or every row a dragged box touched. */
  const paint = ({ rows, how }: Paint) => {
    if (how === "toggle") return togglePick(rows[0]);
    // A run is the rows the list shows between the two, never rows the filter hides.
    const order = matches.map((r) => r.id);
    const [from, to] = [anchor.current ? order.indexOf(anchor.current) : -1, order.indexOf(rows[0])];
    const run = how === "range" && from >= 0 && to >= 0 ? order.slice(Math.min(from, to), Math.max(from, to) + 1) : rows;
    if (how !== "remove") anchor.current = rows[rows.length - 1];
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of run) {
        if (how === "remove") next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const open = data.rows.find((r) => r.id === p.req) ?? null;
  // The suggested passes still open, settled together on the Gates filter as on Today.
  const passes = useMemo(() => data.rows.filter((r): r is GateRow => r.gate?.classification === "pass_candidate" && r.gate.disposition === "unresolved"), [data.rows]);
  const active = cursor ?? open?.id ?? null;

  const openRow = (id: string | null) => {
    setCursor(id);
    void setP({ req: id });
  };

  /** A passage picked on the page selects its row, and walks the open row with it as J and K do. */
  const select = (id: string) => {
    setCursor(id);
    if (p.req) void setP({ req: id });
    reveal(id);
  };

  const move = (step: 1 | -1) => {
    if (!matches.length) return false;
    const i = matches.findIndex((r) => r.id === active);
    const next = matches[Math.max(0, Math.min(matches.length - 1, i < 0 ? 0 : i + step))];
    setCursor(next.id);
    // With the sheet open, J and K walk the open row too, so gates can be settled in a run.
    if (p.req) void setP({ req: next.id, act: null });
    reveal(next.id);
  };
  const at = open ? matches.findIndex((r) => r.id === open.id) : -1;
  const step: DockStep = { prev: () => move(-1), next: () => move(1), at, total: matches.length, noun: "requirement" };

  // D-100: no G here. G starts the app's "G then T" chords; the Gates filter stays a button.
  useKeys(
    [
      { keys: "j", moves: true, label: "Next requirement", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous requirement", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the selected requirement",
        run: (e) => {
          if (!active || activatable(e.target)) return false;
          void setP({ req: active });
        },
      },
      {
        keys: "escape", moves: true,
        label: "Close the requirement",
        enabled: !!p.req,
        // Esc in a field belongs to the field.
        run: (e) => (typingIn(e.target) ? false : void setP({ req: null })),
      },
      { keys: "/", moves: true, label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Requirements" },
  );

  usePaletteActs([
    { id: "gates", label: p.filter === "gates" ? "Show all requirements" : "Show gates only", run: () => void setP({ filter: p.filter === "gates" ? null : "gates" }) },
    ...(open ? [{ id: "close", label: `Close ${open.label}`, shortcut: "Esc", run: () => void setP({ req: null }) }] : []),
  ]);

  const f = data.facts;
  const fileOptions = [...data.reads.map((r) => r.package_item_id), ...(data.rows.some((r) => !r.file) ? [NO_FILE] : [])];
  const fileName = (v: string) => (v === NO_FILE ? NO_FILE_WORDS : (data.reads.find((r) => r.package_item_id === v)?.name ?? "Other file"));
  const fileCount = (v: string) => data.rows.filter((r) => r.kind !== "heading" && (v === NO_FILE ? !r.file : r.file === v)).length;
  const narrowed = p.file ? (data.reads.find((r) => r.package_item_id === p.file) ?? null) : null;
  const activeRow = data.rows.find((r) => r.id === active) ?? null;
  // The RFP's page beside the list, on a wide page, wherever the list has rows from read files.
  // D-376: the views that list requirement rows; the others list forms, removed rows or passages.
  const rowsView = p.filter === "all" || p.filter === "gates" || p.filter === "twice";
  const paged = rowsView && data.reads.length > 0;
  const pagedForms = useMemo(
    () => data.artifacts.flatMap((a) => (a.work?.place && !a.work.place.gone ? [{ id: a.id, name: a.name, words: a.work.words, package_item_id: a.work.place.package_item_id, from_page: a.work.place.from_page, to_page: a.work.place.to_page }] : [])),
    [data.artifacts],
  );
  // D-375: the counts come from the server, the same numbers Ask reads.
  const gateCount = f.gates;
  const originCounts = useMemo(() => {
    const n: Record<GateFilter, number> = { signet: 0, person: 0, taken_off: 0, none: 0, not_sent: 0 };
    for (const r of data.rows) {
      n[gateOrigin(r)]++;
      if (notSent(r.gate)) n.not_sent++;
    }
    return n;
  }, [data.rows]);
  const counts = { all: f.requirements, gates: gateCount, twice: data.rows.filter((r) => r.twin_of).length, artifacts: data.artifacts.length, removed: removedCount(data.removed), left_off: leftOffCount(data.reads) };
  // D-523: the Plan page's views lead Show; each is the filters it sets, so the view lit is the one the filters make.
  const planCount = useMemo(() => planCounts(data.rows), [data.rows]);
  const planNow = p.filter === "all" ? (planViewOf(facets, p.group) ?? "document") : null;
  const showValue: ShowValue = planNow ?? (p.filter as Exclude<(typeof VIEWS)[number], "all">);
  const showOptions = [
    ...PLAN_VIEWS.filter((v) => v === "document" || v === planNow || ((team || !TEAM_PLAN_VIEWS.has(v)) && (v === "expert" ? expertFacet.length > 0 : planCount[v] > 0))).map((v) => ({ value: v as ShowValue, label: PLAN_VIEW_WORDS[v], count: v === "unsure" || v === "no_writer" ? planCount[v] : undefined })),
    ...VIEWS.filter((v) => v !== "all" && (counts[v] > 0 || v === p.filter)).map((v) => ({ value: v as ShowValue, label: VIEW_WORDS[v], count: counts[v] })),
  ];
  // The views' row scrolls sideways when narrow: the view chosen scrolls into view, and an edge that hides views fades (Design, 14 Nov).
  const { navRef: viewsRef, fade: viewsFade } = useTabStrip<HTMLDivElement>(showValue, `${showValue}:${showOptions.length}`, "[data-pressed]");
  const show = (v: ShowValue) => {
    if (!(PLAN_VIEWS as readonly string[]).includes(v)) return void setP({ filter: v as (typeof VIEWS)[number], gate: null, group: null });
    const preset = planPreset(v as PlanView);
    // A view sets its own filters and puts every other one back to Any.
    void setP({ filter: null, mandatory: null, library: null, file: null, expert: null, words: null, gate: null, q: null, group: preset.group, check: preset.facets.check ?? null, kind: preset.facets.kind ?? null, owner: preset.facets.owner ?? null });
  };
  const usual = useSteady(useMemo(() => ({ kind: usualOf(data.rows.map((r) => r.kind)), mandatory: usualOf(data.rows.map((r) => r.mandatory)), response: usualOf(data.rows.map((r) => r.response)) }), [data.rows]));
  // The suggestion most open gates carry: the count line says it once and the Gate column marks only the others.
  const usualGate = useSteady(useMemo(() => {
    const open = data.rows.filter((r) => r.gate && r.gate.disposition === "unresolved" && !r.gate.decided_by && !r.gate.made_by);
    const u = usualOf(open.map((r) => r.gate!.classification));
    return { classification: u, n: open.filter((r) => r.gate!.classification === u).length, of: open.length };
  }, [data.rows]));
  // D-376: said once, in the norm line over the rows.
  const suggestWord = usualGate.classification ? encode("gate_classification", usualGate.classification).label.toLowerCase() : null;
  const suggests = !!suggestWord && usualGate.of > 1 && usualGate.n > 1;
  // A column where every row says the same thing is left out.
  const varies = {
    kind: data.rows.some((r) => r.kind !== usual.kind && r.kind !== "heading"),
    mandatory: data.rows.some((r) => r.mandatory !== usual.mandatory),
    response: data.rows.some((r) => r.response !== usual.response),
  };
  // D-356 (E-27): a Type column for one or two rows is mostly blank width the words need, so those rows carry their type as a
  // tag after their words instead, and the column (and its norm) is drawn only when three or more rows differ. Headings read as
  // headings and are never counted.
  const kindTagged = varies.kind && data.rows.filter((r) => r.kind !== usual.kind && r.kind !== "heading").length <= 2;
  const kindColumn = varies.kind && !kindTagged;
  // D-356: the Gate column is as wide as what its cells say. Where every gate reads only "Open" (the usual suggestion, nobody
  // named, no expert asked) it is narrow, and the requirement takes the rest.
  const gateWide = data.rows.some((r) => r.gate && !plainOpen(r.gate, usualGate.classification ?? undefined));
  // D-356: where every row shown is a gate (the Gates view) and most only say "Open", the norm line says it once and those
  // cells draw blank, at every width. With other rows shown a blank would also mean "no gate", so the word stays.
  // D-618: wherever most gates shown are plain open; a blank cell only where every row is a gate.
  const gatesShown = matches.filter((r) => r.gate);
  const openQuiet = gatesShown.length >= 3 && gatesShown.filter((r) => plainOpen(r.gate!, usualGate.classification ?? undefined)).length * 2 > gatesShown.length;
  const openBlank = openQuiet && gatesShown.length === matches.length;
  // D-391: Type, Requirement level and Answer type say the usual value on every row, in grey, so a blank cell never reads as
  // "not set" (Nikki and Joana, State of Minnesota: a row marked Informational looked unmarked). Rows that differ keep their chip.
  // D-297: most gates are Signet's suggestions, so the Gate column names a person only where one made the gate.
  const gateNorm = originCounts.signet > originCounts.person ? "Signet suggested" : undefined;
  // D-332 E-21: one plain line at every width, saying only what the blank cells mean.
  // D-332 E-21: the place most rows go is said once; only the rows that go somewhere else carry a place. Our Word response is
  // the place a row goes when nothing says otherwise, so it needs no line.
  const place = useMemo(() => usualPlace(data.rows), [data.rows]);
  // The rows draw from one look and one set of acts that keep their identity between renders (`RequirementRow`), so a
  // press on a row's box draws that row again and not the whole list.
  const belowOf = useMemo(() => new Map(data.rows.map((r, i) => [r.id, data.rows[i + 1] ?? null] as const)), [data.rows]);
  // D-427: Join with heading above reads the row over a question.
  // Only a heading cut from the row's own passage is passed, so a join elsewhere does not redraw the row below it.
  const aboveOf = useMemo(
    () =>
      new Map(
        data.rows.map((r, i) => {
          const a = data.rows[i - 1];
          return [r.id, a && isTitlePair({ kind: a.kind, passage_ids: a.passages }, { kind: r.kind, passage_ids: r.passages }) ? a : null] as const;
        }),
      ),
    [data.rows],
  );
  const canSend = !!(experts?.send && experts.targets);
  const look = useMemo<RowLook>(
    () => ({ rfpId, edit, phone, longPress, openQuiet, openBlank, usualGate, usual, place, kindColumn, kindTagged, varies: { mandatory: varies.mandatory, response: varies.response }, paged, people, departments: departments ?? NO_DEPARTMENTS, canSend, grouped: groupStart.size > 0, team }),
    [rfpId, edit, phone, longPress, openQuiet, openBlank, usualGate, usual, place, kindColumn, kindTagged, varies.mandatory, varies.response, paged, people, departments, canSend, groupStart.size, team],
  );
  const latest = useRef({ phone, picking, togglePick, pickInList, openRow, setP });
  useLayoutEffect(() => {
    latest.current = { phone, picking, togglePick, pickInList, openRow, setP };
  });
  const rowActs = useMemo<RowActs>(
    () => ({
      // D-286: while picking on a phone a tap picks; a long press starts picking there.
      open: (id) => (latest.current.phone && latest.current.picking ? latest.current.togglePick(id) : latest.current.openRow(id)),
      show: (id) => latest.current.openRow(id),
      focus: (id) => setCursor(id),
      pick: (id, run) => latest.current.pickInList(id, run),
      more: (id, act) => {
        setCursor(id);
        void latest.current.setP({ req: id, act });
      },
      send: (id) => void latest.current.setP({ send: `heading:${id}` }),
    }),
    [],
  );
  const norms = [
    ...(place !== "word" ? [{ column: "Goes in", usual: DESTINATION_WORDS[place], say: `Goes in ${placeInSentence(place)} unless the row shows a different place` }] : []),
    ...(openQuiet ? [{ column: "Gate", usual: "Open · Not sent", say: suggests ? `Gates are open and not sent, and Signet suggests ${suggestWord}, unless a row shows more` : "Gates are open and not sent unless a row shows more" }] : suggests ? [{ column: "Gate", usual: suggestWord!, say: `Signet suggests ${suggestWord} for ${usualGate.n} of ${count(usualGate.of, "open gate")}` }] : []),
  ];

  return (
    <div data-page-bleed className="@container/page flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-1 px-4 pt-4 pb-3 @xl:px-7">
        {/* Rule 16: one count line, counts only (D-376). The suggestion most open gates carry is in the norm line over the rows;
            the library's levels are counts in the Library filter, and Check library coverage is in More. */}
        <p className={cn(ROLE.count, "flex flex-wrap items-center gap-x-1 gap-y-1")}>
          <span className="min-w-0">
            {/* Counts a reader acts on, in plain words. */}
            {f.requirements} requirements · {f.questions} to answer ·{" "}
            {/* What a gate is sits on the count itself rather than a paragraph under it. */}
            <Tooltip>
              <TooltipTrigger className={cn("rounded-xs underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring", f.unresolved > 0 && "font-semibold text-foreground")}>
                {f.unresolved === 0 ? `${gateCount} ${gateCount === 1 ? "gate" : "gates"}` : f.unresolved === gateCount ? `${gateCount} open ${gateCount === 1 ? "gate" : "gates"}` : `${f.unresolved} of ${gateCount} gates open`}
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-sm text-meta">
                A gate is a requirement that can make TSI not eligible. Examples: a license, a bond or a certification. A person passes or fails each one before the pursue decision.
              </TooltipContent>
            </Tooltip>
          </span>
          {windowed && <span>· Long list: your browser&apos;s Find sees only the rows on screen. Use Find here (/) to search every row.</span>}
          {data.coverage?.running && (
            <span role="status" className="text-activity">
              · Reading the library against each question.
            </span>
          )}
        </p>
        {/* One line per file, with who confirmed its list; its "to confirm type" filters to that file's rows the two reads differ on, and "Show every row" then to all of that file's rows. */}
        <FileLists
          rfpId={rfpId}
          reads={data.reads}
          confirm={confirm}
          actorName={actorName}
          reread={edit?.reread}
          checking={p.check && p.check !== "unsure" ? { mode: p.check, file: p.file } : null}
          onCheck={(mode, file) => void setP(p.check === mode && (p.file ?? file) === file ? { check: null } : { check: mode, file, filter: null })}
          only={p.file}
          onEveryFile={() => void setP({ file: null, check: null })}
          gated={gated}
        />
        {experts && rowsView && <SentToExperts rfpId={rfpId} docs={experts.docs} close={experts.close} newLink={experts.newLink} />}
        {/* Rule 16: the one list toolbar (list-toolbar.tsx): views, facets, Find, then the secondary acts. */}
        {/* Design, 14 Nov: one look for the views at every width. They take their own row, which scrolls sideways when narrow, so they stay segments with their counts. */}
        <div ref={viewsRef} className={cn("mt-2 -mx-4 flex overflow-x-auto px-4 py-1 [scrollbar-width:none] @xl:-mx-7 @xl:px-7", fadeMask(viewsFade))}>
          <Segmented
            label="Show"
            className="shrink-0"
            value={showValue}
            // D-297: the Gate filter and the Gates view choose on one axis, so a view puts the filter back to Any.
            onValueChange={show}
            options={showOptions}
          />
        </div>
        <ListToolbar
          filters={
            <>
                {rowsView && (
                  <>
                    {/* D-376: one file's rows at a time (Nikki, 11-04: a revised RFP and a sample agreement added to the list). Rows typed by hand have no file. */}
                    {fileOptions.length > 1 && (
                      <FacetMenu name="File" value={p.file} options={fileOptions} labelFor={fileName} faceFor={(v) => chipName(fileName(v))} count={fileCount} onChange={(v) => void setP({ file: v, check: null })} />
                    )}
                    {/* Kind decides what reaches Draft, so its filter always shows; D-198: the rule is its tooltip, not a sentence beside it. */}
                    <FacetMenu name="Type" value={p.kind} options={KINDS} onChange={(v) => void setP({ kind: v })} tip="Only Questions go to Draft." />
                    {/* D-297: whose gate a row is. Picking one puts the view back on All, so the two never contradict. */}
                    <FacetMenu name="Gate" value={p.gate} options={GATE_FILTERS} labelFor={(v) => GATE_FILTER_WORDS[v as GateFilter]} count={(v) => originCounts[v as GateFilter]} onChange={(v) => void setP({ gate: v as GateFilter | null, filter: v ? null : p.filter })} />
                    <FacetMenu name="Requirement level" value={p.mandatory} options={MANDATORY_LEVEL} onChange={(v) => void setP({ mandatory: v })} />
                    {team && expertFacet.length > 0 && <FacetMenu name="Expert" value={p.expert} options={expertFacet.map(([k]) => k)} labelFor={(v) => expertFacet.find(([k]) => k === v)?.[1].label ?? "Someone else"} count={(v) => expertFacet.find(([k]) => k === v)?.[1].n ?? 0} onChange={(v) => void setP({ expert: v })} />}
                    {owners.length > 0 && <FacetMenu name="Writer" value={p.owner} options={[...owners.map(([id]) => id), NO_OWNER]} labelFor={ownerName} onChange={(v) => void setP({ owner: v })} />}
                    {/* D-393: only once a person has changed some row's words. */}
                    {(changedCount > 0 || p.words) && (
                      <FacetMenu name="Words" value={p.words} options={WORDS_VALUES} labelFor={(v) => WORDS_WORDS[v as (typeof WORDS_VALUES)[number]]} count={(v) => (v === "changed" ? changedCount : data.rows.filter((r) => r.kind !== "heading").length - changedCount)} onChange={(v) => void setP({ words: v as (typeof WORDS_VALUES)[number] | null })} />
                    )}
                    {data.coverage?.at && (
                      // D-376: the library's levels are counted here, where they filter, not in the count line.
                      <FacetMenu name="Library" value={p.library} options={COVERAGE_LEVELS} labelFor={(v) => COVERAGE_WORDS[v as keyof typeof COVERAGE_WORDS]} count={(v) => data.coverage?.counts[v as (typeof COVERAGE_LEVELS)[number]] ?? 0} onChange={(v) => void setP({ library: v as (typeof COVERAGE_LEVELS)[number] | null })} />
                    )}
                  </>
                )}
            </>
          }
          // D-376: Find and More stay in every view that lists something to find; only the filters that do not apply leave.
          find={p.filter !== "artifacts" && <FindField ref={findRef} value={p.q ?? ""} onChange={(q) => void setP({ q })} label={p.filter === "removed" ? "Find a removed row" : p.filter === "left_off" ? "Find a passage" : "Find a requirement"} />}
          acts={
            p.filter !== "artifacts" && (
              <>
                {/* Add question stays in a narrow pane; the acts after it wait in More there (list-toolbar.tsx). */}
                {edit && <RequirementDialog rfpId={rfpId} save={edit.add} />}
                {/* D-395: one home, the Gates view; the File filter carries into the export. */}
                {gatesExport && p.filter === "gates" && <ExportGates rfpId={rfpId} rows={data.rows} file={p.file} actorName={actorName} acts={gatesExport} departmentKey={departmentKey} />}
                {/* D-243: places nobody has confirmed that send an answer somewhere other than Word; any writer confirms them all at once, or reads the RFP's instructions for them (D-248). */}
                {edit?.confirmPlaces && edit.place && <ConfirmPlaces rfpId={rfpId} waiting={f.places_to_confirm} suggested={f.places_suggested} said={f.places_said} instructions={f.instructions} confirm={edit.confirmPlaces} place={edit.place} read={edit.readPlaces} unread={edit.unreadPlaces} unconfirm={edit.unconfirmPlaces} />}
                {/* D-376: the acts reached for less often wait in More at every width. */}
                {edit && <ReadTheRfpAgain rfpId={rfpId} reread={edit.reread} inMore />}
                {edit && rowsView && phone && !picking && <MoreOnly item={() => <DropdownMenuItem onClick={() => setPickOn(true)}>Select rows</DropdownMenuItem>} />}
                {f.questions > 0 && <CheckCoverageInMore rfpId={rfpId} coverage={data.coverage} read={readCoverage} />}
                {matrix && <MatrixInMore rfpId={rfpId} on={matrix.on} empty={matrix.empty} canWrite={matrix.canWrite} />}
                {experts && <ClosedReviewsInMore docs={experts.docs} />}
              </>
            )
          }
        />
      </div>

      {/* Narrowed to one file: said where the list is, since the counts above are the whole RFP's. One press back to everything. */}
      {narrowed && rowsView && (
        <p aria-live="polite" className="flex shrink-0 flex-wrap items-center gap-x-1 border-t border-border bg-muted/40 px-4 py-1.5 text-table @xl:px-7">
          <span className="min-w-0 truncate">
            Showing <b className="font-semibold">{narrowed.name}</b> only
          </span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <button type="button" onClick={() => void setP({ file: null, check: null })} className={cn(LINK_ALONE, "shrink-0 rounded-xs")}>
            Show every file
          </button>
        </p>
      )}

      {p.filter === "gates" && passes.length > 1 && suggestedActs && (
        <SuggestedPassesDisclosure className="shrink-0 border-t border-border px-4 py-2.5 @xl:px-7" rfpId={rfpId} actorId={actorId} actorName={actorName} passes={passes} acts={suggestedActs} />
      )}

      <div className="flex min-h-0 flex-1">
      <div className="@container relative flex min-w-0 flex-1 flex-col">
      {edit && picking && rowsView && (
        // D-286: on a phone the bar sits at the foot of the screen, in thumb reach: the count and Clear, then the acts.
        <div
          role="toolbar"
          aria-label="Change the selected requirements"
          className={cn(
            "flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border bg-selection py-1 pr-4 text-table @xl:pr-7",
            // Over the list's head when it fits on one line; on a narrow pane it wraps and takes its own room (D-535).
            matches.length > 0 ? "absolute inset-x-0 top-px z-30 sm:@max-3xl:static sm:@max-3xl:shrink-0" : "shrink-0",
            "max-sm:sticky max-sm:top-auto max-sm:bottom-0 max-sm:order-last max-sm:h-auto max-sm:flex-wrap max-sm:gap-y-2 max-sm:border-t max-sm:border-b-0 max-sm:py-2.5 max-sm:pb-[max(0.625rem,env(safe-area-inset-bottom))] max-sm:text-body max-sm:shadow-[0_-8px_16px_-12px_oklch(0.2_0.03_257/.25)]",
          )}
        >
          <span className="flex w-8 shrink-0 justify-center pl-3 @xl:w-12 @xl:pl-7">
            <Checkbox
              aria-label={pickedShown === matches.length ? "Clear every requirement shown" : `Select all ${matches.length} requirements shown`}
              checked={pickedShown === matches.length}
              indeterminate={pickedShown > 0 && pickedShown < matches.length}
              onCheckedChange={() => setPicked(pickedShown === matches.length ? new Set() : new Set(matches.map((r) => r.id)))}
              // On a phone the box answers a 44 px press around it.
              className={cn(BOX, "max-sm:after:block max-sm:after:-inset-[15px]")}
            />
          </span>
          <span aria-live="polite" className="shrink-0 font-semibold">
            {picked.size === 0 ? "Tap rows to select them" : `${picked.size} selected`}
            {picked.size > pickedShown && <span className="font-normal text-muted-foreground"> · {picked.size - pickedShown} not shown</span>}
          </span>
          <button type="button" onClick={stopPicking} className={cn(LINK_ALONE, "shrink-0 rounded-sm px-1 max-sm:-my-[13px] max-sm:px-2 max-sm:py-[13px]")}>
            {picked.size === 0 ? "Done" : "Clear"}
          </button>
          {picked.size > 0 && (
          <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 max-sm:ml-0 max-sm:basis-full max-sm:justify-start max-sm:gap-2 max-sm:pl-4 max-sm:[&_button]:h-11 max-sm:[&_button]:px-3.5 max-sm:[&_button]:text-body">
            {pickedQuestions.length > 0 && writers.length > 0 && <AssignPickedTo rfpId={rfpId} ids={pickedQuestions} people={writers} assign={edit.owner} onDone={() => setPicked(new Set())} />}
            {pickedPlaceable.length > 0 && edit.placeRows && <PlacePicked rfpId={rfpId} ids={pickedPlaceable.map((r) => r.id)} own={pickedPlaceable.filter((r) => r.goes?.from === "own").length} place={edit.placeRows} unplace={edit.unplaceRows} onDone={() => setPicked(new Set())} />}
            {pickedOwnable.length > 0 && edit.expert && <ExpertForPicked rfpId={rfpId} ids={pickedOwnable} people={people} departments={departments ?? []} set={edit.expert} onDone={() => setPicked(new Set())} />}
            {edit.askExperts && <SendGatesToExperts rfpId={rfpId} emailOn={emailOn} rows={pickedAskable} left={picked.size - pickedAskable.length} people={people} ask={edit.askExperts} departments={departments} sendDepartment={edit.sendDepartment} onDone={() => setPicked(new Set())} />}
            {/* D-584: every gate act for the picked rows in one menu; Make gates asks which group answers them. */}
            {edit.markGate && (gateableForMenu.length > 0 || gatedForMenu.length > 0) && <GatesFor rfpId={rfpId} gateable={gateableForMenu} gated={gatedForMenu} groups={groupChoices} mark={edit.markGate} unmark={edit.unmarkGate} setGroup={edit.setGroup} unsetGroup={edit.unsetGroup} onDone={() => setPicked(new Set())} />}
            {/* D-535: one order at every width, the primary last. A narrow bar wraps rather than hiding an act. */}
            <PickedMore rfpId={rfpId} ids={data.rows.filter((r) => picked.has(r.id)).map((r) => r.id)} headings={data.rows.filter((r) => r.kind === "heading")} gates={pickedOpenGates} move={edit.moveRows} unmove={edit.unmoveRows} previewMove={edit.previewMove} join={edit.joinRows} unjoin={edit.unjoinRows} oneGate={edit.oneGate} separate={edit.separateGates} onDone={() => setPicked(new Set())} />
            <MarkPicked rfpId={rfpId} rows={data.rows.filter((r) => picked.has(r.id)).map((r) => ({ id: r.id, kind: r.kind, heading_level: r.heading_level, mandatory: r.mandatory, category: r.category }))} change={edit.kinds} unmark={edit.unmarkKinds} setLevels={edit.levels} setCategories={edit.categories} onDone={() => setPicked(new Set())} />
          </span>
          )}
        </div>
      )}
      {p.filter === "artifacts" ? (
        <Artifacts artifacts={data.artifacts} rfpId={rfpId} actorId={actorId} addArtifact={edit?.addArtifact} people={people.filter((x) => x.id !== actorId)} reminders={formReminders} />
      ) : p.filter === "removed" ? (
        <RemovedRows rfpId={rfpId} reads={data.reads} removed={data.removed} putBack={edit?.restore} q={p.q ?? ""} />
      ) : p.filter === "left_off" ? (
        <LeftOffList rfpId={rfpId} reads={data.reads} addPassage={edit?.addPassage} q={p.q ?? ""} />
      ) : matches.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-auto border-t border-border">
          <EmptyState icon={ListChecks}
            className="px-4 @xl:px-7"
            title={data.rows.length === 0 ? "No requirements yet" : "Nothing matches these filters"}
            body={data.rows.length === 0 ? (edit ? "The requirements are read with the RFP’s files, from Files. You can also add a question by hand." : "The requirements are read with the RFP’s files, from Files.") : undefined}
          />
        </div>
      ) : (
        <Table scroll="pane" fixed inset="page" stack picking={picking} norms={norms} frameClassName="border-t border-border" aria-label="Requirements" aria-rowcount={windowed ? lines.length + 1 : undefined}>
          <TableHeader sticky>
            <TableRow className={cn("group/head", edit && "h-10")}>
              {/* The page inset pads this first column 28 px from 36rem up, so the column widens with it or the box clips. */}
              {edit && (
                <TableHead className="w-8 pl-3 @xl:w-12">
                  <Checkbox
                    aria-label={pickedShown === matches.length ? "Clear every requirement shown" : `Select all ${matches.length} requirements shown`}
                    checked={pickedShown === matches.length}
                    indeterminate={pickedShown > 0 && pickedShown < matches.length}
                    onCheckedChange={() => setPicked(pickedShown === matches.length ? new Set() : new Set(matches.map((r) => r.id)))}
                    className={BOX}
                  />
                </TableHead>
              )}
              <TableHead className="w-[88px] @2xl:w-[76px]">No.</TableHead>
              <TableHead className="w-auto">Requirement</TableHead>
              {kindColumn && (
                <TableHead hide="2xl" className="w-[124px]">
                  Type
                </TableHead>
              )}
              {varies.mandatory && (
                <TableHead hide="2xl" className="w-[140px]">
                  Requirement level
                </TableHead>
              )}
              {varies.response && (
                <TableHead hide="3xl" className={cn("w-[112px]", paged && "@5xl/page:hidden")}>
                  Answer type
                </TableHead>
              )}
              {/* D-297: the verdict drops last, so the Gate column stays beside the file too, narrower, and Answer type gives way first. */}
              {/* D-509: who each row goes to, beside its gate. */}
              {team && <TableHead hide="2xl" className={cn("w-[200px]", paged && "@5xl/page:hidden")}>Expert</TableHead>}
              <TableHead hide="2xl" className={cn(gateWide ? "w-[236px]" : "w-[136px]", gateWide && paged && "@5xl/page:w-[178px]")} norm={gateCount > 0 ? gateNorm : undefined}>Gate</TableHead>
              {/* D-523: the tick, at every width: a person works down the list against the RFP. */}
              {/* The last column takes the page inset's 28 px from 36rem up, as the first does, or its button clips. */}
              <TableHead className={cn("w-[96px]", !edit && "@xl:w-[112px]")}>Checked</TableHead>
              {edit && (
                // The detail holds the same acts, so a pane too narrow for the column drops it.
                <TableHead hide="xl" className="w-10 @xl:w-[68px]">
                  <span className="sr-only">More</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody ref={bodyRef}>
            {padTop > 0 && <TableGapRow height={padTop} colSpan={12} />}
            {indexes.map((i) => {
              const line = lines[i];
              if (!line) return null;
              if ("group" in line)
                return (
                  <TableGroupRow key={line.key} data-index={measure ? i : undefined} aria-rowindex={windowed ? i + 2 : undefined} ref={measure} colSpan={12}>
                    {line.group.label} <span className="font-normal text-muted-foreground">{line.group.rows.length}</span>
                  </TableGroupRow>
                );
              const r = line.row;
              return <RequirementRow key={r.id} index={windowed ? i : undefined} measure={measure} row={r} above={aboveOf.get(r.id) ?? null} below={belowOf.get(r.id) ?? null} active={r.id === active} current={r.id === p.req} picked={picked.has(r.id)} field={fields.get(r.id)} fileLabel={fileShown.has(r.id) ? (r.file ? bareName(fileName(r.file)) : fileName(NO_FILE)) : null} look={look} acts={rowActs} />;
            })}
            {padBottom > 0 && <TableGapRow height={padBottom} colSpan={12} />}
          </TableBody>
        </Table>
      )}

      {open && rowsView && (
        <Detail key={`${open.id}:${p.act ?? ""}`} act={p.act} onActDone={() => void setP({ act: null })} step={step} onSendSection={experts?.send && experts.targets && open.kind === "heading" ? () => void setP({ send: `heading:${open.id}` }) : undefined} row={open} above={data.rows[data.rows.findIndex((r) => r.id === open.id) - 1] ?? null} below={data.rows[data.rows.findIndex((r) => r.id === open.id) + 1] ?? null} rfpId={rfpId} actorId={actorId} actorName={actorName} record={record} edit={edit} onClose={() => void setP({ req: null, act: null })} reads={data.reads} rows={data.rows} confirmWords={confirmWords} people={people} writers={writers} departments={departments} picked={picked.size} placePicked={pickedPlaceable.length === 1 && pickedPlaceable[0].id === open.id ? 0 : pickedPlaceable.length} />
      )}
      </div>
      {experts?.send && experts.targets && (
        <SendToExpert
          rfpId={rfpId}
          open={!!p.send}
          onOpenChange={(o) => !o && void setP({ send: null })}
          target={sendTarget(p.send)}
          targets={experts.targets}
          send={experts.send}
          addForm={edit?.addArtifact}
          emailOn={emailOn}
        />
      )}
      {paged && <SourcePane rfpId={rfpId} files={data.reads} rows={data.rows} active={activeRow} onPick={select} only={p.file} onFile={(file) => p.file && void setP({ file })} picked={picked} onPaint={edit && rowsView ? paint : undefined} forms={pagedForms} onForm={() => void setP({ filter: "artifacts", req: null })} />}
      </div>
    </div>
  );
}

/** How every row of the list draws. The same for all of them; it changes only with the data, the filters or the device. */
interface RowLook {
  rfpId: string;
  edit?: EditActs;
  phone: boolean;
  longPress: ReturnType<typeof useLongPress>;
  openQuiet: boolean;
  openBlank: boolean;
  usualGate: { classification: string | undefined };
  usual: { kind: string | undefined; mandatory: string | undefined; response: string | undefined };
  place: ReturnType<typeof usualPlace>;
  kindColumn: boolean;
  kindTagged: boolean;
  varies: { mandatory: boolean; response: boolean };
  paged: boolean;
  people: ExpertPerson[];
  departments: Array<ExpertDepartment & { key?: string | null }>;
  canSend: boolean;
  /** D-523: By expert draws the rows under their expert's heading, so a row does not name its expert again. */
  grouped: boolean;
  team: boolean;
}

/** What a row's presses do. One object for the whole list, so a row that did not change is not drawn again. */
interface RowActs {
  /** A press on the row or its label: opens it, or picks it while picking on a phone. */
  open: (id: string) => void;
  /** Enter or Space on the row: always opens it. */
  show: (id: string) => void;
  focus: (id: string) => void;
  /** The row's box: one row, or with Shift the run from the last box pressed. */
  pick: (id: string, run: boolean) => void;
  more: (id: string, act: "split" | "join" | null) => void;
  send: (id: string) => void;
}

/**
 * One row of the list. A big RFP lists hundreds (PECO: about 750), so a row draws again only when its own props change:
 * picking a row or moving the cursor draws that row again, not the whole list.
 */
const RequirementRow = memo(function RequirementRow({ index, measure, row: r, above, below, active, current, picked, field, fileLabel, look, acts }: { /** Its line in the table, while the list draws only the rows on screen. */ index: number | undefined; measure: ((el: Element | null) => void) | undefined; row: RequirementView; above: RequirementView | null; below: RequirementView | null; active: boolean; current: boolean; picked: boolean; /** Rows of one form question: the field, named first. */ field: FormField | undefined; /** D-393: the file's name where the row names it, else null. */ fileLabel: string | null; look: RowLook; acts: RowActs }) {
  const { rfpId, edit, phone, longPress, openQuiet, openBlank, usualGate, usual, place, kindColumn, kindTagged, varies, paged, people, departments, canSend, team } = look;
  // D-584: the gate's group, or Signet's suggestion, for the Gate column.
  const groupOfRow = r.gate && r.gate.disposition !== "not_a_gate" ? gateGroupWords(r, groupWordsFrom(departments), (id) => departments.find((d) => d.id === id)?.key) : null;
  // Shift on the box, between its click and its change.
  const shift = useRef(false);
  return (
    <TableRow
      ref={measure}
      data-row={r.id}
      data-index={measure ? index : undefined}
      aria-rowindex={index === undefined ? undefined : index + 2}
      aria-current={current || undefined}
      selected={active}
      tabIndex={0}
      // D-286: while picking on a phone a tap picks; a long press starts picking there.
      onOpen={() => acts.open(r.id)}
      {...(edit && phone ? longPress : {})}
      // A row is a tab stop and opens on Enter or Space; the page's J/K cursor follows focus.
      onFocus={() => acts.focus(r.id)}
      onKeyDown={(e) => {
        // Space on a row's box picks it, and Enter on its More opens the menu; neither opens the row.
        if ((e.target as HTMLElement).closest("button, a, [role=checkbox], [role=menu]")) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          acts.show(r.id);
        }
      }}
      className={cn("group outline-none focus-visible:focus-ring focus-visible:-outline-offset-2", !active && picked && "bg-selection hover:bg-selection")}
    >
      {edit && (
        <TableCell
          stack="pick"
          className="w-8 cursor-pointer pl-3 @xl:w-12"
          // The whole cell picks, not just the 14 px box, and never opens the row.
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) acts.pick(r.id, e.shiftKey);
          }}
        >
          <Checkbox
            aria-label={`Select ${r.label}`}
            checked={picked}
            onClick={(e) => {
              e.stopPropagation();
              shift.current = e.shiftKey;
            }}
            onCheckedChange={() => {
              acts.pick(r.id, shift.current);
              shift.current = false;
            }}
            className={BOX}
          />
        </TableCell>
      )}
      <TableCell stack="lead" className={cn("max-w-0 truncate font-mono text-meta whitespace-nowrap tabular-nums max-sm:whitespace-normal", r.kind === "heading" && !r.source_label && "text-tertiary")}>
        <RowLink param="req" id={r.id} onOpen={() => acts.open(r.id)}>
          {r.label}
        </RowLink>
        {/* On a phone the gate reads beside the label ("1.04 · Open gate"), with the kind where it isn't the usual one.
            Between a phone and @2xl it sits under the requirement (D-297), where it has the width to say who. */}
        {/* D-356: a plain open gate in the Gates view says nothing here, not even the dot (the norm line says it). */}
        {r.gate && openBlank && !groupOfRow && plainOpen(r.gate, usualGate.classification ?? undefined) ? (
          <span className="hidden max-sm:inline max-sm:sr-only">Open gate</span>
        ) : r.gate && (
          <span className="hidden overflow-hidden font-sans max-sm:inline-flex max-sm:max-w-full max-sm:items-center max-sm:before:mx-1.5 max-sm:before:text-tertiary max-sm:before:content-['·']">
            <GateCell gate={r.gate} narrow quiet={openQuiet} blank={openBlank} usualClass={usualGate.classification ?? undefined} group={groupOfRow} />
          </span>
        )}
        {kindColumn && r.kind !== usual.kind && r.kind !== "heading" && (
          <span className="hidden font-sans text-muted-foreground max-sm:inline max-sm:before:mx-1.5 max-sm:before:text-tertiary max-sm:before:content-['·']">{kindLabel(r)}</span>
        )}
        {/* D-509: on a phone the Expert column is hidden, so the row's expert reads here ("1.04 · Open gate · Joana Budish"). */}
        {team && OWNABLE_KINDS.includes(r.kind) && r.expert && !look.grouped && (
          <span className="hidden font-sans max-sm:inline max-sm:before:mx-1.5 max-sm:before:text-tertiary max-sm:before:content-['·']">
            <ExpertCell expert={r.expert} />
          </span>
        )}
      </TableCell>
      {/* Narrow panes wrap the whole requirement instead of cutting it to a few words; wide ones keep one line and the detail holds the rest. */}
      <TableCell stack="body" className="max-w-0">
        {/* The words keep 12rem before a mark sits beside them: in a narrow column the marks wrap under the words, never squeeze them out (Nikki, Oakland CC). The column is its own container, so a column squeezed by the panes beside it (under 20rem, about 30 letters) shows three lines, not a few letters. */}
        <span className="@container/req block">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          {/* D-174: a heading reads as one, and boilerplate steps back, so the questions stand out. */}
          <span className={cn("min-w-0 flex-1 basis-48 text-pretty", r.kind === "heading" && "font-semibold", (r.kind === "boilerplate" || r.kind === "lead_in" || r.checked) && "text-muted-foreground")}>
            {/* D-332 E-16: two lines at every width (three on a phone), ending in "…" between words. The whole text stays in the
                row for a screen reader (the clamp is CSS only), in the title, and in the detail a click or tap opens (D-105). */}
            <RowLines text={r.text} field={field} />
            {/* D-393: the row's file where it differs from the row above, and "Words changed" where a person changed them: history, so plain muted words, wrapped, never cut. */}
            {(fileLabel !== null || r.words) && (
              <span className="mt-0.5 flex flex-wrap gap-x-1.5 text-meta font-normal text-muted-foreground">
                {fileLabel !== null && <span className="min-w-0 break-words">{fileLabel}</span>}
                {fileLabel !== null && r.words && <span aria-hidden="true">·</span>}
                {r.words && <span className="whitespace-nowrap">Words changed</span>}
              </span>
            )}
            {r.twin_of && <span className="mt-0.5 block text-meta font-normal text-muted-foreground">Listed twice: the same question as {r.twin_of.label ?? "another row"}</span>}
            {/* D-402: a one-choice gate says how many choices it holds; a choice row says whose gate it is in. */}
            {r.gate?.choices && <span className="mt-0.5 block text-meta font-normal text-muted-foreground">One of {r.gate.choices.length} choices</span>}
            {r.gate?.choice_of && <span className="mt-0.5 block text-meta font-normal text-muted-foreground">A choice in the gate on {r.gate.choice_of.name}</span>}
            {/* A heading's marks go on a quiet line under its title, so neither cuts the other at any width. */}
            {r.kind === "heading" && ((r.prints && r.prints.value !== "contents") || placeShows(r.goes, place)) && (
              <span className="block truncate font-normal [&>span]:mr-2">
                <PlaceMark goes={r.goes} usual={place} />
                <PrintMark prints={r.prints} />
              </span>
            )}
          </span>
          {/* Below @2xl the marker drops under the text rather than squeezing it. */}
          <AnswerOnlyMark words={r.question_words} />
          {r.scan?.open && <span className="shrink-0 text-meta font-semibold text-gov-unverified @max-2xl:order-last @max-2xl:basis-full">Confirm words</span>}
          {r.reads_differ && <span className="shrink-0 text-meta font-semibold text-gov-unverified @max-2xl:order-last @max-2xl:basis-full">Confirm type</span>}
          {r.gate && (
            // A phone has it beside the label; the outer span keeps the viewport rule apart from the pane's.
            <span className="contents max-sm:hidden">
              {/* Queried on the table's frame, not this column's: the gate drops under the words only when the Gate column itself is hidden. */}
              <span className="order-last hidden min-w-0 basis-full overflow-hidden @max-2xl/table:flex">
                <GateCell gate={r.gate} narrow quiet={openQuiet} blank={openBlank} usualClass={usualGate.classification ?? undefined} group={groupOfRow} />
              </span>
            </span>
          )}
          {/* D-356: with no Type column, a row of another type says it after its words, at every width. */}
          {kindTagged && r.kind !== usual.kind && r.kind !== "heading" && (
            <IdentityTag hue={requirementKindHue(r.kind)} className="shrink-0 self-center">
              {kindLabel(r)}
            </IdentityTag>
          )}
          {/* D-243, D-332 E-21: where the answer goes, only on a row going somewhere other than the usual place. */}
          {r.kind !== "heading" && <PlaceMark goes={r.goes} usual={place} />}
          {/* D-261: a heading that won't go in the table of contents says so, after its title above. */}
          <LibraryMark library={r.library} className="@max-[20rem]/req:shrink" />
          {/* D-205: the owner as the Draft list shows it, a chip at the row's end. */}
          {r.owner && <Avatar name={r.owner.name} id={r.owner.id} label={`${r.kind === "instruction" ? "Confirms" : "Writer"}: ${r.owner.name}`} size="sm" className="self-center" />}
        </span>
        </span>
      </TableCell>
      {/* D-206: the kind as its identity tag, the same hue as its mark on the file; one kind throughout says it once, in the detail. */}
      {kindColumn && (
        <TableCell hide="2xl" className="max-w-0 whitespace-nowrap">
          <TableNorm usual={r.kind === usual.kind} word={kindLabel(r)}>
            <IdentityTag hue={requirementKindHue(r.kind)}>{kindLabel(r)}</IdentityTag>
          </TableNorm>
        </TableCell>
      )}
      {varies.mandatory && (
        <TableCell hide="2xl" className="max-w-0 truncate whitespace-nowrap">
          {r.kind === "heading" ? null : (
            <TableNorm usual={r.mandatory === usual.mandatory} word={label(r.mandatory)}>
              {label(r.mandatory)}
            </TableNorm>
          )}
        </TableCell>
      )}
      {varies.response && (
        <TableCell hide="3xl" className={cn("max-w-0 truncate whitespace-nowrap", paged && "@5xl/page:hidden")}>
          {r.kind === "heading" ? null : (
            <TableNorm usual={r.response === usual.response} word={responseWord(r.response)}>
              {responseWord(r.response)}
            </TableNorm>
          )}
        </TableCell>
      )}
      {team && (
        <TableCell hide="2xl" className={cn("max-w-0 truncate whitespace-nowrap", paged && "@5xl/page:hidden")}>
          <ExpertCell expert={OWNABLE_KINDS.includes(r.kind) && !look.grouped ? r.expert : undefined} />
        </TableCell>
      )}
      <TableCell hide="2xl" className="max-w-0 overflow-hidden whitespace-nowrap">
        <GateCell gate={r.gate} usualClass={usualGate.classification ?? undefined} quiet={openQuiet} blank={openBlank} group={groupOfRow} />
      </TableCell>
      <TableCell stack="end" className="py-0" onClick={(e) => e.stopPropagation()}>
        <RowTick rfpId={rfpId} row={r} set={edit?.check} />
      </TableCell>
      {edit && (
        <TableCell hide="xl" className="w-10 py-0" onClick={(e) => e.stopPropagation()}>
          <RowMore rfpId={rfpId} people={people} departments={departments} row={r} above={above} below={below} edit={edit} onPick={(act) => acts.more(r.id, act)} onSend={canSend && r.kind === "heading" ? () => acts.send(r.id) : undefined} />
        </TableCell>
      )}
    </TableRow>
  );
});

function Detail({
  step,
  act,
  onActDone,
  row,
  above,
  below,
  rfpId,
  actorId,
  actorName,
  record,
  edit,
  onClose,
  reads,
  rows,
  confirmWords,
  people,
  writers,
  departments,
  picked,
  placePicked = 0,
  onSendSection,
}: {
  /** D-287: Previous and Next in the sheet's header on a phone. */
  step: DockStep;
  /** D-270: a heading's section sent whole to an expert. */
  onSendSection?: () => void;
  /** X-3: the act the row's More menu picked, opened as the detail opens. */
  act?: "split" | "join" | "expert" | null;
  /** Clears the picked act once it is done, so an Undo that brings the rows back does not open it again. */
  onActDone?: () => void;
  row: RequirementView;
  /** The rows over and under this one in the list, for Join. */
  above: RequirementView | null;
  below: RequirementView | null;
  rfpId: string;
  actorId: string;
  actorName: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  edit?: EditActs;
  onClose: () => void;
  /** The files read for requirements and every row, for the crop of the row's page. */
  reads: RequirementsData["reads"];
  rows: RequirementView[];
  confirmWords?: Act;
  people: OwnerPerson[];
  writers: OwnerPerson[];
  /** D-509: the departments a row's expert can be. */
  departments?: Array<{ id: string; name: string; key?: string | null; members: number }>;
  /** How many rows are picked. Then Make a gate lives on the bar and aims at them, never at this open row, and Edit says it changes this row only. */
  picked: number;
  /** D-532: picked rows Goes in for N on the bar would set, or 0 when that is only this row; the place line points there. */
  placePicked?: number;
}) {
  const zone = useZone();
  const team = useTeamFeatures();
  const g = row.gate;
  // D-309: a gate recorded Not a gate is no longer one, so the detail says who took it off instead of the gate's form.
  const off = g?.disposition === "not_a_gate";
  const heading = row.kind === "heading";
  // D-221: a lead-in prints as written and takes no answer, so it shows no response format, limit or answer slot.
  const lead = row.kind === "lead_in";
  const meta = [heading ? null : label(row.mandatory), heading || lead ? null : responseWord(row.response), !lead && row.character_limit ? `${row.character_limit.toLocaleString()} character limit` : null, !lead && row.slot ? `Answer slot ${row.slot}` : null, lead ? "Included word for word, no answer" : null, row.parent_label ? `Part of ${row.parent_label}` : null].filter(Boolean);
  return (
    <Dock
      label={`${row.label} detail`}
      rowId={row.id}
      step={step}
      onClose={onClose}
      title={
        <>
          <span className={cn(!(heading && !row.source_label) && "font-mono")}>{heading && !row.source_label ? kindLabel(row) : row.label}</span>
          {g && !off && <span className="font-normal text-muted-foreground"> · Gate</span>}
        </>
      }
    >
      <div className="grid gap-5 px-4 py-4 @xl:px-7 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          {/* D-350: joined rows keep the file's lines, bullets and numbers. */}
          {row.scan ? (
            <ScannedWords text={row.text} scan={row.scan} className="max-w-measure font-reading text-reading text-pretty whitespace-pre-line" />
          ) : (
            // D-407: a buyer's table in the row reads as a table.
            <RfpWords text={row.text} className="max-w-measure font-reading text-reading text-pretty whitespace-pre-line" />
          )}
          {row.scan && <ScanLegend text={row.text} scan={row.scan} />}
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
            <IdentityTag hue={requirementKindHue(row.kind)}>{kindLabel(row)}</IdentityTag>
            {meta.join(" · ")}
          </p>
          {row.taught.map((line) => (
            <p key={line} className="max-w-measure text-table text-pretty text-muted-foreground">
              {line}
            </p>
          ))}
          {row.words && <WordsLine words={row.words} zone={zone} />}
          {row.kind === "question" && <RowOwner rfpId={rfpId} row={row} people={writers} assign={edit?.owner} />}
          {/* D-509: who the row goes to. Signet's suggestion until a person chooses; it never becomes the Writer (D-302). */}
          {OWNABLE_KINDS.includes(row.kind) &&
            team &&
            (edit?.expert ? (
              <ExpertPicker
                key={`${row.id}:${expertValue(row.expert)}`}
                expert={row.expert}
                people={people}
                departments={departments ?? []}
                startOpen={act === "expert"}
                set={(expert) => {
                  const fd = new FormData();
                  fd.set("requirement_ids", row.id);
                  fd.set("expert", expert);
                  return edit.expert!(rfpId, fd);
                }}
              />
            ) : (
              <p className="flex flex-wrap items-baseline gap-x-2 text-table">
                <span className="text-muted-foreground">Expert</span>
                {expertLabel(row.expert)}
              </p>
            ))}
          {/* D-584: a gate's group, who chose it, and Change; or Signet's suggestion and Choose. */}
          {row.gate && row.gate.disposition !== "not_a_gate" && <GroupLine rfpId={rfpId} row={row} departments={departments ?? []} zone={zone} mark={edit?.markGate} setGroup={edit?.setGroup} unsetGroup={edit?.unsetGroup} />}
          <PlaceLine rfpId={rfpId} row={row} place={edit?.place} confirm={edit?.confirmPlaces} picked={placePicked} />
          <PrintLine rfpId={rfpId} row={row} set={edit?.printHeading} />
          <QuestionPrintLine rfpId={rfpId} row={row} set={edit?.printQuestion} />
          {onSendSection && (
            <button type="button" onClick={onSendSection} className={cn(LINK_ALONE, "w-fit rounded-xs text-table")}>
              Send this section to an expert…
            </button>
          )}
          {row.passage_gone && (
            // Read again cut the file differently and kept this row because someone worked on it (Code, #727).
            <p className="max-w-measure border-l-2 border-gov-unverified-border pl-3 text-table text-pretty">
              <b className="font-semibold text-gov-unverified">Check its words against the file.</b> The RFP was read again and cut differently, so these words no longer match a passage on its page.{" "}
              {edit ? "If they run two things together, use Split; if they are half of one, use Join." : "A writer can split or join it."}
            </p>
          )}
          {row.reads_differ && (
            <div className="flex max-w-measure flex-col gap-2 border-l-2 border-gov-unverified-border pl-3 text-table text-pretty">
              {row.kind === "boilerplate" && row.kind_from ? (
                // D-252: boilerplate carried from another RFP, where the reader would have sent the row to Draft.
                <p>
                  <b className="font-semibold text-gov-unverified">Confirm its type.</b> Marked boilerplate because {row.kind_from}, but this RFP&apos;s read has it as {A_KIND[row.reads_differ] ?? label(row.reads_differ).toLowerCase()}.{" "}
                  {edit ? "Choose the one it is." : "It stays boilerplate, off the list of mandatory requirements, until a writer chooses its type."}
                </p>
              ) : row.kind === "boilerplate" ? (
                // D-208: only the check on boilerplate's own words leaves a boilerplate row marked (a split reads as a question).
                <p>
                  <b className="font-semibold text-gov-unverified">Confirm its type.</b> It reads as boilerplate, but it tells the bidder what to do{obligationPhrase(row.text) ? <>: &ldquo;{obligationPhrase(row.text)!.replace(/[.!?]+$/, "")}&rdquo;</> : ""}.{" "}
                  {edit ? "Choose the one it is, or select its row and use Mark as for a question." : "It stays boilerplate, off the list of mandatory requirements, until a writer chooses its type."}
                </p>
              ) : (
              <p>
                <b className="font-semibold text-gov-unverified">Confirm its type.</b> The two reads of the RFP differ: one read this as {A_KIND[row.kind] ?? label(row.kind).toLowerCase()}, the other as{" "}
                {A_KIND[row.reads_differ] ?? label(row.reads_differ).toLowerCase()}. {edit ? "Choose the one it is, or select its row and use Mark as for another type." : `It stays ${A_KIND[row.kind] ?? label(row.kind).toLowerCase()} until a writer chooses its type.`}
              </p>
              )}
              {edit && <SettleKind rfpId={rfpId} row={row} change={edit.kinds} />}
            </div>
          )}
          <PassageCrop rfpId={rfpId} row={row} files={reads} rows={rows} />
          {row.scan && <WordsCheck rfpId={rfpId} row={row} confirm={confirmWords} />}
          {edit && (
            // On a phone the acts wrap rather than run off the sheet's edge, each a 44 px press (D-287, D-293).
            <div className="-ml-2 flex flex-wrap items-center gap-1 max-sm:[&_button]:h-11">
              <RequirementDialog
                rfpId={rfpId}
                save={edit.save}
                requirementId={row.id}
                picked={picked}
                values={{
                  text: row.text,
                  label: row.source_label ?? "",
                  mandatory_level: row.mandatory,
                  kind: row.kind,
                  heading_level: String(row.heading_level ?? 1),
                  details: {
                    category: row.category,
                    response_type: row.response,
                    character_limit: row.character_limit === null ? "" : String(row.character_limit),
                    page_limit: row.page_limit === null ? "" : String(row.page_limit),
                    evaluation_weight: row.evaluation_weight === null ? "" : String(row.evaluation_weight),
                    answer_sheet: row.answer_slot?.sheet ?? "",
                    answer_cell: row.answer_slot?.cell ?? "",
                  },
                }}
              />
              <RequirementDialog rfpId={rfpId} save={edit.add} below={{ id: row.id, name: row.label }} />
              {!g && edit.markGate && picked === 0 && GATEABLE_KINDS.includes(row.kind) && (() => {
                // D-584: Make a gate asks which group answers it, Signet's suggestion first.
                const key = suggestedGroup(row, (id) => departments?.find((d) => d.id === id)?.key);
                const sug = departments?.find((d) => d.key === key);
                return <GatesFor rfpId={rfpId} label="Make a gate" variant="ghost" gateable={[{ id: row.id, name: row.label, suggested: sug ? { id: sug.id, name: sug.name } : null }]} gated={[]} groups={(departments ?? []).map((d) => ({ id: d.id, name: d.name }))} mark={edit.markGate} unmark={edit.unmarkGate} />;
              })()}
              {(() => {
                const j = joinPair(row, above, below);
                // D-564: two headings are named by their words, as the list shows them, and the button keeps its menu name.
                const both = j && !j.heading && j.first.kind === "heading" && j.next.kind === "heading";
                return j && <JoinWithNext label={j.heading || both ? joinName(j, row) : undefined} rfpId={rfpId} requirementId={j.first.id} name={j.heading ? j.first.text : both ? quotedWords(j.first.text) : j.first.label} next={{ id: j.next.id, name: both ? quotedWords(j.next.text) : j.next.label, text: j.next.text }} join={edit.join} startOpen={act === "join"} heading={j.heading ? j.first.text : undefined} from={row.id} unjoin={edit.unjoinRows} onDone={onActDone} />;
              })()}
              {edit.split && /\S\s+\S/.test(row.text) && <SplitRow rfpId={rfpId} row={{ id: row.id, name: row.label, text: row.text, kind: row.kind, heading_level: row.heading_level }} split={edit.split} unsplit={edit.unsplit} startOpen={act === "split"} />}
              <RemoveRequirement rfpId={rfpId} requirementId={row.id} name={row.label} words={row.text} remove={edit.remove} restore={edit.restore} onRemoved={onClose} />
            </div>
          )}
          <div>
            <h3 className="mb-1 text-meta font-semibold text-muted-foreground">Where the package says it</h3>
            <CitationList refs={row.citations} />
          </div>
          {row.library && <LibraryDetail library={row.library} />}
        </div>
        {g && off ? (
          <div className="flex min-w-0 flex-col gap-2">
            <p className="max-w-measure text-table text-pretty">
              <b className="font-semibold">Not a gate.</b>
              {g.decided_by && (
                <>
                  {" "}
                  Removed as a gate by {g.decided_by}
                  {g.decided_at ? `, ${formatDateTime(g.decided_at, zone)}` : ""}.
                </>
              )}
              {/* D-402: a choice row's note says what its own line below says, with the link, so it shows once. */}
              {g.notes && !g.choice_of && <span className="block text-muted-foreground">&ldquo;{g.notes}&rdquo;</span>}
            </p>
            {g.choice_of && <ChoiceOfLine keptName={g.choice_of.name} href={`/rfps/${rfpId}/requirements?req=${encodeURIComponent(g.choice_of.id)}`} />}
            {g.experts.length > 0 && <GateExperts experts={g.experts} rfpId={rfpId} />}
            {/* D-240: Make a gate opens this gate again and the record keeps the Not a gate decision. The link names this row, so it shows with rows picked too. */}
            {!GATEABLE_KINDS.includes(row.kind) ? null : edit?.markGate ? (
              <MakeGate rfpId={rfpId} rows={[gateRow(row)]} mark={edit.markGate} unmark={edit.unmarkGate} link="Make it a gate again" />
            ) : (
              <WhoCan action="app/rfps/[rfp_id]/requirements/actions.ts markGateAction" act="make gates" />
            )}
          </div>
        ) : g && (
          <div className="flex min-w-0 flex-col gap-3">
            {edit?.unmarkGate && g.removable && (
              <div className="-ml-2 flex flex-wrap items-center gap-1">
                {edit.unmarkGate && g.removable && <TakeOffGate rfpId={rfpId} gateId={g.gate_id} name={row.label} unmark={edit.unmarkGate} />}
              </div>
            )}
            {g.made_by ? (
              <MadeGateLine gate={g} zone={zone} />
            ) : (
              <div>
                <h3 className="mb-1 flex flex-wrap items-center gap-2 text-meta font-semibold text-muted-foreground">
                  Why Signet suggests {encode("gate_classification", g.classification).label.toLowerCase()}
                  <ConfidenceMeter value={g.confidence} />
                </h3>
                <p className="max-w-measure text-table text-pretty">{g.rationale}</p>
                {g.citations.length > 0 && (
                  <div className="mt-1.5">
                    <CitationList refs={g.citations} />
                  </div>
                )}
              </div>
            )}
            {g.choices && <GateChoicesLine rfpId={rfpId} gateId={g.gate_id} choices={g.choices} split={g.split} separate={g.disposition === "unresolved" && !g.decided_by && !g.experts.some((e) => e.via) ? edit?.separateGates : undefined} />}
            {g.chosen && <p className="text-table text-pretty">The experts named: {choiceWords(g.chosen)}</p>}
            {g.decided_by && (
              <p className="border-l-2 border-border pl-3 text-table">
                <b className={cn("font-semibold", GOV_TEXT[encode("gate_disposition", g.disposition).family])}>{encode("gate_disposition", g.disposition).label}</b> by {g.decided_by}
                {g.decided_at ? `, ${formatDateTime(g.decided_at, zone)}` : ""}
                {g.notes && <span className="block text-muted-foreground">&ldquo;{g.notes}&rdquo;</span>}
              </p>
            )}
            {g.experts.length > 0 && <GateExperts experts={g.experts} rfpId={rfpId} />}
            {g.proposed ? (
              <p className="text-meta text-muted-foreground">
                Proposed by {g.proposed.by}, {monthDay(g.proposed.at, zone)}: &lsquo;{g.proposed.statement}&rsquo; Waiting for a writer to confirm it on{" "}
                <TextLink inline href="/content/facts">
                  Facts
                </TextLink>
                .
              </p>
            ) : edit?.propose && g.proposable && <ProposeFact rfpId={rfpId} gateId={g.gate_id} actorName={actorName} propose={edit.propose} />}
            {edit ? (
              <GateForm {...gateFormProps(rfpId, g)} actorId={actorId} record={record} keys />
            ) : (
              <WhoCan action="app/rfps/[rfp_id]/requirements/actions.ts recordGateDisposition" act="decide gates" />
            )}
          </div>
        )}
      </div>
    </Dock>
  );
}

/**
 * D-235, D-271: who was asked about this gate, and what each said. The gate passes on its own only when every one
 * says TSI meets it; any "can't as written" leaves it for a person to decide here.
 */
function GateExperts({ experts, rfpId }: { experts: GateExpert[]; rfpId: string }) {
  const zone = useZone();
  const meets = experts.filter((e) => e.verdict === "meets").length;
  // D-455: someone who said it is not theirs is not counted among those who sign it off.
  const signing = experts.filter((e) => e.verdict !== "not_ours").length;
  const said = experts.length > 1 && signing > 0 ? ` · ${meets} of ${signing} say we meet it` : "";
  return (
    <div>
      <h3 className="mb-1 text-meta font-semibold text-muted-foreground">Asked{said}</h3>
      <ul className="flex flex-col gap-2 text-table">
        {experts.map((e, i) => {
          const words = ownWords(e.answer, e.verdict).trim();
          const section = e.via === "section" ? " (the whole section)" : "";
          return (
            <li key={i} className="max-w-measure text-pretty">
              {e.verdict ? (
                <>
                  {e.name}
                  {section}:{" "}
                  <b className={cn("font-semibold", e.verdict === "meets" ? GOV_TEXT.supports : "text-attention")}>{VERDICT_LABEL[e.verdict]}</b>
                  {e.answered_at ? `, ${monthDay(e.answered_at, zone)}` : ""}
                  {words && <span className="mt-0.5 block border-l-2 border-border pl-3 whitespace-pre-line">{e.verdict === "not_ours" ? `Named: ${words}` : words}</span>}
                </>
              ) : e.status === "answered" ? (
                <>
                  {e.name}
                  {section} answered{e.answered_at ? `, ${monthDay(e.answered_at, zone)}` : ""}, and has not said whether we meet it:
                  <span className="mt-0.5 block border-l-2 border-border pl-3 whitespace-pre-line">{e.answer}</span>
                </>
              ) : e.department_id ? (
                <>
                  With {e.name}
                  {e.due_at ? (e.due_at < new Date().toISOString() ? `, late since ${monthDay(e.due_at, zone)}` : `, reply by ${monthDay(e.due_at, zone)}`) : ""}. <TextLink inline href={`/people/departments/${e.department_id}`}>{e.name}&rsquo;s page</TextLink>
                </>
              ) : (
                <>
                  On {e.name}&rsquo;s link{section}{e.due_at ? `, due ${monthDay(e.due_at, zone)}` : ""}.
                </>
              )}
            </li>
          );
        })}
      </ul>
      {/* A department's item lives on its page, linked above; Review lists only the experts' questions. */}
      {experts.some((e) => !e.department_id) && (
      <TextLink inline href={`/rfps/${rfpId}/review`} className="mt-1 inline-block text-meta">
        Expert questions on Review
      </TextLink>
      )}
    </div>
  );
}

/**
 * D-205: the row's owner, in the pane under its words, with the picker Draft uses. On an instruction the
 * owner is the person who confirms TSI can comply; on a question, who writes it. A viewer reads the name.
 */
function RowOwner({ rfpId, row, people, assign }: { rfpId: string; row: RequirementView; people: OwnerPerson[]; assign?: Act }) {
  const name = row.owner ? (people.find((p) => p.id === row.owner!.id)?.name ?? row.owner.name) : null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-table">
      <span className="shrink-0 text-muted-foreground">{row.kind === "instruction" ? "Who confirms we can comply" : "Writer"}</span>
      {assign ? (
        <OwnerPicker
          key={row.id}
          ownerName={name}
          ownerId={row.owner?.id}
          people={people}
          openKey="o"
          noun={row.kind === "instruction" ? "person" : "writer"}
          assign={(input) => {
            const fd = new FormData();
            fd.set("requirement_ids", row.id);
            fd.set("owner_id", input.owner_id ?? "");
            fd.set("reason", input.reason ?? "");
            return assign(rfpId, fd);
          }}
        />
      ) : (
        name ? (
          <span className="inline-flex items-center gap-1.5 self-center">
            <Avatar name={name} id={row.owner?.id} size="xs" decorative />
            {name}
          </span>
        ) : (
          <span className="text-muted-foreground">{row.kind === "instruction" ? "Nobody yet" : "No writer yet"}</span>
        )
      )}
    </div>
  );
}

/** The kind a read gave, as the choice reads: "Is it a question to answer or an instruction?" */
const KIND_CHOICE: Record<string, string> = { question: "A question to answer", instruction: "An instruction", lead_in: "A lead-in", boilerplate: "Boilerplate", heading: "A heading", furniture: "Boilerplate" };
const KIND_OF_READ: Record<string, string> = { furniture: "boilerplate" };

/** A row the two reads differ on, settled where it is read, with the existing mark-kind act (D-195). */
function SettleKind({ rfpId, row, change }: { rfpId: string; row: RequirementView; change: Act }) {
  const [pending, start] = useTransition();
  // D-221: boilerplate that ends on a colon may be a lead-in the response carries, so that is a choice too.
  const choices = [...new Set([row.kind, KIND_OF_READ[row.reads_differ!] ?? row.reads_differ!, ...(row.kind === "boilerplate" && readsAsLeadIn(row.text) ? ["lead_in"] : [])])];
  const pick = (kind: string) => {
    const fd = new FormData();
    fd.set("requirement_ids", row.id);
    fd.set("kind", kind);
    fd.set("heading_level", kind === "heading" ? String(row.heading_level ?? 1) : "");
    start(async () => {
      const r = await change(rfpId, fd);
      // No router.refresh(): the act revalidates the page already, and a second transition can commit the URL from before the
      // press, sending the open row (?req) back to the row just settled.
      toast(r.message);
    });
  };
  return (
    <div role="group" aria-label="Choose the type" className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground">Is it</span>
      {choices.map((k) => (
        <Button key={k} type="button" size="sm" variant="outline" disabled={pending} onClick={() => pick(k)}>
          {KIND_CHOICE[k] ?? label(k)}
        </Button>
      ))}
    </div>
  );
}

function Artifacts({ artifacts, rfpId, actorId, addArtifact, people, reminders = {} }: { artifacts: ArtifactView[]; rfpId: string; actorId: string; addArtifact?: Act; people: OwnerPerson[]; reminders?: Record<string, FormReminder> }) {
  const add = addArtifact && <AddArtifact rfpId={rfpId} add={addArtifact} />;
  if (!artifacts.length) {
    return (
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        {add}
        <EmptyState icon={Paperclip} className="px-4 @xl:px-7" title="No forms or exhibits named yet" body="Signed forms and pricing sheets appear here once the instructions name them." />
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto border-t border-border">
      {add}
      <ul>
        {/* D-412: the forms that need someone first (Copy back, Late, With an expert, Not sent), then the rest, In the bid last. */}
        {[...artifacts]
          .sort((x, y) => (x.work ? STATE_ORDER[x.work.state] : 3) - (y.work ? STATE_ORDER[y.work.state] : 3))
          .map((a) => (
            <ArtifactRow key={a.id} rfpId={rfpId} actorId={actorId} artifact={a} canEdit={!!addArtifact} people={people} reminder={a.work?.with ? reminders[a.work.with.person_id] : undefined} />
          ))}
      </ul>
    </div>
  );
}

/**
 * X-3. A row's own acts where the eye is: Split, Join with next and, on a heading, how it prints and sending its section.
 * Each opens the row's detail, where the same acts live, with the picked one started.
 */
/** On 83 rows a standing "…" is loud: it shows on the row under the pointer or the cursor, while its menu is open, and always on touch. */
/**
 * The pair Join with next acts on for a row: the row and the row below, neither a heading or (D-564) both headings; or
 * (D-427) a heading and the question cut from the same passage, from either row of the pair.
 */
export function joinPair(row: RequirementView, above: RequirementView | null, below: RequirementView | null): { first: RequirementView; next: RequirementView; heading: boolean } | null {
  const pair = (h: RequirementView, q: RequirementView) => !h.sent_section && isTitlePair({ kind: h.kind, passage_ids: h.passages }, { kind: q.kind, passage_ids: q.passages });
  if (below && pair(row, below)) return { first: row, next: below, heading: true };
  // A question cut from the heading above joins back into it first; Join rows still joins it with the row below.
  if (above && pair(above, row)) return { first: above, next: row, heading: true };
  // D-564, D-569: any other row takes the row below it, of any kind; a section sent to an expert goes with it.
  return below ? { first: row, next: below, heading: false } : null;
}

/** A heading's words as a dialog names it: in quotes, cut at a word past 60 characters. */
const quotedWords = (text: string) => {
  const t = text.trim();
  return `“${t.length > 60 ? `${t.slice(0, 59).replace(/\s+\S*$/, "")}…` : t}”`;
};

/** The Join act's one name, the same in the row's menu and its detail. */
export const joinName = (join: { next: RequirementView; heading: boolean }, row: RequirementView): string =>
  !join.heading ? "Join with next…" : join.next.id === row.id ? "Join with heading above…" : "Join with question below…";

const ROW_MORE = "text-muted-foreground data-popup-open:bg-surface-hover opacity-0 focus-visible:opacity-100 data-popup-open:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 group-data-selected/row:opacity-100 pointer-coarse:opacity-100";

function RowMore({ row, above, below, edit, onPick, onSend, rfpId, people, departments }: { row: RequirementView; above: RequirementView | null; below: RequirementView | null; edit: EditActs; onPick: (act: "split" | "join" | null) => void; onSend?: () => void; rfpId: string; people: ExpertPerson[]; departments: ExpertDepartment[] }) {
  const more = useRef<HTMLButtonElement>(null);
  const [expertOpen, setExpertOpen] = useState(false);
  const canSplit = !!edit.split && /\S\s+\S/.test(row.text);
  const join = joinPair(row, above, below);
  const canJoin = !!join;
  const prints = (row.kind === "heading" && !!row.prints) || (row.kind === "question" && !!edit.printQuestion);
  // D-509: every row that takes an expert can change it here.
  const reExpert = OWNABLE_KINDS.includes(row.kind) && !!edit.expert;
  if (!canSplit && !canJoin && !prints && !onSend && !reExpert) return null;
  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger ref={more} aria-label={`More for ${row.label}`} render={<Button variant="ghost" size="icon-sm" className={cn(ROW_MORE, expertOpen && "opacity-100")} />}>
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {reExpert && <DropdownMenuItem onClick={() => setExpertOpen(true)}>Change expert…</DropdownMenuItem>}
        {canSplit && <DropdownMenuItem onClick={() => onPick("split")}>Split…</DropdownMenuItem>}
        {join && <DropdownMenuItem onClick={() => onPick("join")}>{joinName(join, row)}</DropdownMenuItem>}
        {prints && <DropdownMenuItem onClick={() => onPick(null)}>In the response…</DropdownMenuItem>}
        {/* D-270: the heading's whole section, as its detail's link sends it. */}
        {onSend && <DropdownMenuItem onClick={onSend}>Send this section to an expert…</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    {/* D-509: beside the row, as the approved mockup shows; the row stays where it is. */}
    {reExpert && (
      <ExpertPopover
        name={row.label}
        expert={row.expert}
        people={people}
        departments={departments}
        open={expertOpen}
        onOpenChange={setExpertOpen}
        anchor={more}
        set={(expert) => {
          const fd = new FormData();
          fd.set("requirement_ids", row.id);
          fd.set("expert", expert);
          return edit.expert!(rfpId, fd);
        }}
      />
    )}
    </>
  );
}

/**
 * D-393: who changed the row's words, with Ask when Ask did it, and when; opened, the file's words against the words now,
 * word by word. Undo stays where it is (the row's More and Activity): this line only shows.
 */
function WordsLine({ words: w, zone }: { words: NonNullable<RequirementView["words"]>; zone: string }) {
  const who = `${w.by}${w.with_ask ? " with Ask" : ""}, ${formatDateTime(w.at, zone)}`;
  const said = w.times > 1 ? `Words changed ${w.times} times, last by ${who}` : `Words changed by ${who}`;
  // Split or joined after the change: the file's words are no longer this row's alone, so there is no Before to open.
  if (w.before === null) return <p className="max-w-measure text-table text-pretty text-muted-foreground">{said}</p>;
  return (
    <details className="group/words max-w-measure text-table">
      <summary className={cn(LINK_ALONE, "flex w-fit cursor-pointer list-none items-center rounded-xs text-pretty pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden")}>
        {said}
      </summary>
      <div className="mt-2 flex flex-col gap-1 border-l-2 border-border pl-3">
        <span className="text-meta font-semibold text-muted-foreground">Before</span>
        <p className="font-reading text-reading leading-6 whitespace-pre-wrap text-pretty">
          {w.parts.map((part, i) =>
            part.kind === "add" ? (
              <ins key={i} className={cn("rounded-bar bg-diff-add text-foreground no-underline", w.parts[i - 1]?.kind === "del" && "ml-0.5")}>
                {part.text}
              </ins>
            ) : part.kind === "del" ? (
              <del key={i} className="rounded-bar bg-diff-del text-foreground line-through decoration-foreground/60 decoration-[1.5px]">
                {part.text}
              </del>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )}
        </p>
      </div>
    </details>
  );
}

/** D-407: a row's words in the list, a buyer's table as its rows' words. */
function RowLines({ text, field }: { text: string; field?: FormField }) {
  const words = rowsAsWords(text);
  if (field)
    return (
      <span>
        <span className="block break-words">{field.field}</span>
        <span className="line-clamp-1 text-meta text-muted-foreground" title={field.question}>
          {field.question}
        </span>
      </span>
    );
  return (
    <span className="line-clamp-2 whitespace-pre-line max-sm:line-clamp-3" title={words}>
      {words}
    </span>
  );
}


/** D-509: the Expert column's words; Signet's suggestion reads quieter than a person's choice. A row with no expert and no suggestion stays blank, so the column is not a list of "No expert yet". */
function ExpertCell({ expert }: { expert: RequirementView["expert"] | undefined }) {
  if (!expert) return null;
  const quiet = !expert || expert.suggested || expert.kind === "none";
  return (
    <span className={cn(quiet && "text-muted-foreground")}>
      {expertLabel(expert)}
      {expert?.suggested && ", suggested"}
    </span>
  );
}
