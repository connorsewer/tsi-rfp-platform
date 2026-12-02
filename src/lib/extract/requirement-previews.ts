import { and, eq, inArray, ne } from "drizzle-orm";
import type { ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { latestStepJob } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { content_items, exhibit_versions, package_items, required_artifacts, requirement_gates, requirements, rfp_exhibits } from "@/lib/domain/schema";
import { isJobLive } from "@/lib/extract/jobs";
import { HEADING_PRINT } from "@/lib/domain/enums";
import { isHeadingPrint, PRINT_WORDS } from "./heading-print-words";
import { alreadySaid, printsQuestion, questionRow } from "./question-print";
import { count, plural } from "@/lib/format/count";
import { docState, libraryDocuments } from "@/lib/library/artifact-match";
import { latestCoverage } from "@/lib/library/coverage";
import { currentFiles, personnelKind } from "@/lib/library/key-personnel";
import { DOCUMENT_ORIGIN } from "@/lib/retrieve/import/documents";
import { label, lowerLabel } from "@/lib/rfp/labels";
import { REQUIREMENT_CATEGORIES } from "./details";
import { actorName } from "@/lib/shell/people";
import { clipAtWord } from "@/lib/text/clip";
import { encode } from "@/lib/tsi/governance-map";
import { gateFormProps, suggestedDisposition } from "./gate-choices";
import { pressNow, SUGGESTED_NOTE, suggestedGatesToMark } from "./gate-suggested";
import { checkInput, hangsOff, itemWord, KIND_WORDS, LEVEL_WORDS, levelFor, planJoin, planSplit, REMOVED_STATUS, requirementDependents, type RequirementKind, type SplitInput } from "./edit";
import { changedDetails, detailColumns, detailsOf, type DetailColumns, type RequirementDetails } from "./details";
import { removable } from "./gate-mark";
import { oneGateSentence, planOneGate } from "./gate-group";
import { choosableDepartment } from "./gate-group-set";
import { choiceWords } from "./choice-words";
import { GATEABLE_KINDS, NOT_GATEABLE } from "./gateable";
import { DESTINATION_WORDS, destinations, fileRowRefusal, isDestination, placeInSentence, planRows, waitingCount } from "./destinations";
import { ANSWER_DESTINATION } from "@/lib/domain/enums";
import { normalize } from "./requirements";
import { readFilePlan } from "./read-file";
import { rereadRefusal, touchedRequirementIds } from "./reread";
import { scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { rowsFromFile } from "./sources";
import { atStake, whoIsTold } from "./dropped-words";
import { takeOffPreview } from "./not-in-new-version";
import { moveWords, placeName, planMove, type MoveInput } from "./move";
import { planPassageRow } from "./add-passage";
import { putBackCheck } from "./requirement-undo";
import { isTitlePair } from "./title-split";
import { rowsAsWords } from "@/lib/text/rich";
import { copyCheck } from "@/lib/review/expert-copy";
import { holdsCopy } from "@/lib/library/artifacts";
import { tsiDay } from "@/lib/time/days";
import { rowNamer } from "./row-name";

/**
 * What each Requirements act's card says before anyone presses it, and what it
 * read to say it. A preview refuses, in the one shape, when there is nothing to show: the row or form
 * is gone, or the act would change nothing. The checks the act itself makes stay in the act; a preview
 * repeats only those a card shouldn't be made without. Requirements and forms keep no version, so a
 * preview's version is a digest of the fields it read (`digest`). A requirement's words and a form's
 * name are read from the buyer's files, so a card that says them says where they came from.
 */

type Preview = ActionPreview | ActionRefusal;
type Requirement = typeof requirements.$inferSelect;
type Form = typeof required_artifacts.$inferSelect;

const nope = (message: string) => refuse("invalid_input", message);

const NO_ROW = "That requirement is not on this RFP's list. Read Requirements again for its id.";
const NO_FORM = "That form or exhibit is not on this RFP's list. Read Requirements again, on ?filter=artifacts, for its id.";
const NO_GATE = "That gate is not on this RFP's list. Read Requirements again, on ?filter=gates, for its id.";

const rowOf = (db: Db, rfp_id: string, id: string) => {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, id)).get();
  return r && r.rfp_id === rfp_id && r.status !== REMOVED_STATUS ? r : undefined;
};
const formOf = (db: Db, rfp_id: string, id: string) => {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get();
  return a && a.rfp_id === rfp_id && !a.merged_into ? a : undefined;
};

const rowVersion = (r: Requirement) => ({ [`requirements:${r.requirement_id}`]: digest(r.requirement_text, r.source_label, r.mandatory_level, r.kind, r.heading_level, r.status, r.ordinal) });
const formVersion = (a: Form) => ({ [`required_artifacts:${a.required_artifact_id}`]: digest(a.name, a.provided, a.content_item_id, a.provided_by, a.provided_at, a.kind, ...(a.exhibit_id ? [a.exhibit_id] : [])) });

/** The kind a row would be marked, as the page's menu says it: "Instruction", "Heading 2". */
const kindWords = (kind: string, level: number | null) => (kind === "heading" ? `Heading ${level ?? 1}` : (KIND_WORDS[kind as RequirementKind] ?? kind));

type Fields = { text: string; label?: string | null; mandatory_level: string; kind: string; heading_level?: number | null; question_print?: boolean | null };

export function addPreview(db: Db, i: Fields & { rfp_id: string; after?: string | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const bad = checkInput(i);
  if (bad) return nope(bad);
  const above = i.after ? rowOf(db, i.rfp_id, i.after) : undefined;
  if (i.after && !above) return nope(NO_ROW);
  const ids = db.select({ id: requirements.requirement_id, o: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, i.rfp_id)).all();
  const what = itemWord(i.kind, levelFor(i.kind, i.heading_level) ?? null).toLowerCase();
  const where = above ? ` under ${named(above)}` : i.label?.trim() ? ` as ${i.label.trim()}` : "";
  return {
    says: `Add a ${what}${where}: ${quoted(clipAtWord(i.text.trim(), 120))}${i.kind === "question" && i.question_print === false ? "; its words are left out of the response, only its answer is included" : ""}`,
    shows: { text: i.text.trim(), label: i.label?.trim() || null, mandatory: i.mandatory_level, kind: kindWords(i.kind, levelFor(i.kind, i.heading_level) ?? null) },
    // Where it goes rests on the list as it stands: a row added or moved since moves the card on.
    versions: above ? rowVersion(above) : { [`requirements:${i.rfp_id}`]: digest(ids.sort((a, b) => a.id.localeCompare(b.id))) },
    ...(above ? { from: "buyer_file" as const } : {}),
  };
}

/** D-349: the passage that becomes a boilerplate row, and where it goes. */
export function addPassagePreview(db: Db, i: { rfp_id: string; passage_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const plan = planPassageRow(db, i);
  if (typeof plan === "string") return nope(plan);
  const above = plan.after ? rowOf(db, i.rfp_id, plan.after) : undefined;
  const ids = db.select({ id: requirements.requirement_id, o: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, i.rfp_id)).all();
  const page = plan.passage.page ? ` from page ${plan.passage.page}` : "";
  return {
    says: `Add ${quoted(clipAtWord(plan.text, 120))}${page} as a boilerplate row, ${above ? `after ${named(above)}` : "where it reads in the file"}.`,
    shows: { text: plan.text, label: plan.passage.label ?? null, kind: kindWords("boilerplate", null) },
    versions: { [`requirements:${i.rfp_id}`]: digest(ids.sort((a, b) => a.id.localeCompare(b.id)).map((r) => `${r.id}:${r.o}`)) },
    from: "buyer_file",
  };
}

/** D-209: what a correction does to the row's details, in the card's words. */
function detailChanges(set: DetailColumns, moved: Array<keyof DetailColumns>): string[] {
  const n = (v: number) => v.toLocaleString("en-US");
  return moved.map((k) => {
    switch (k) {
      case "category":
        return `put it under ${lowerLabel(set.category!)}`;
      case "response_type":
        return `make its answer ${label(set.response_type!).toLowerCase()}`;
      case "character_limit":
        return set.character_limit ? `limit it to ${n(set.character_limit)} characters` : "take its character limit off";
      case "page_limit":
        return set.page_limit ? `limit it to ${n(set.page_limit)} ${set.page_limit === 1 ? "page" : "pages"}` : "take its page limit off";
      case "evaluation_weight":
        return set.evaluation_weight !== null && set.evaluation_weight !== undefined ? `weight it ${n(set.evaluation_weight)}` : "take its weight off";
      case "answer_slot":
        return set.answer_slot ? `fill ${set.answer_slot.sheet}, cell ${set.answer_slot.cell}` : "take its answer cell off";
    }
  });
}

export function editPreview(db: Db, i: Fields & RequirementDetails & { rfp_id: string; requirement_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = rowOf(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(NO_ROW);
  const bad = checkInput(i, r.requirement_text);
  if (bad) return nope(bad);
  const details = detailColumns(i, r);
  if (!details.ok) return nope(details.message);
  const moved = changedDetails(details.set, r);
  const level = levelFor(i.kind, i.heading_level) ?? null;
  const next = { text: i.text.trim(), label: i.label?.trim().slice(0, 80) || null, mandatory: i.mandatory_level, kind: i.kind, level };
  const before = { text: r.requirement_text, label: r.source_label, mandatory: r.mandatory_level, kind: r.kind, level: r.heading_level };
  const changes = [
    next.text !== before.text && "reword it",
    next.label !== before.label && (next.label ? `number it ${next.label}` : "take its number off"),
    next.mandatory !== before.mandatory && `mark it ${next.mandatory}`,
    (next.kind !== before.kind || next.level !== before.level) && `mark it ${kindWords(next.kind, next.level)}`,
    ...detailChanges(details.set, moved),
  ].filter((c): c is string => !!c);
  if (!changes.length) return nope("Nothing changed: it already reads that way.");
  if (r.kind === "question" && next.kind !== "question") {
    const why = hangsOff(requirementDependents(db, r.requirement_id));
    if (why) return nope(`${why}, so it has to stay a question.`);
  }
  return {
    says: `Correct ${named(r)}: ${changes.join(", ")}`,
    shows: { before: { ...before, ...Object.fromEntries(moved.map((k) => [k, detailsOf(r)[k]])) }, after: { ...next, ...Object.fromEntries(moved.map((k) => [k, details.set[k]])) } },
    versions: rowVersion(r),
    from: "buyer_file",
  };
}

export function kindsPreview(db: Db, i: { rfp_id: string; requirement_ids: string[]; kind: string; heading_level?: number | null; level_chosen?: boolean | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  if (!(Object.keys(KIND_WORDS) as string[]).includes(i.kind)) return nope("Choose what type of item they are.");
  const level = levelFor(i.kind, i.heading_level);
  if (level === undefined) return nope("Choose the heading's level: 1 to 4.");
  const ids = [...new Set(i.requirement_ids)];
  const rows = ids.map((id) => rowOf(db, i.rfp_id, id));
  if (!ids.length || rows.some((r) => !r)) return nope(NO_ROW);
  const found = rows as Requirement[];
  // D-587: a level the person chose changes a heading already at that level when no person has set it yet.
  const changing = found.filter((r) => r.kind !== i.kind || r.heading_level !== level || (i.kind === "heading" && !!i.level_chosen && !r.heading_level_by));
  const held = changing.filter((r) => r.kind === "question" && i.kind !== "question" && hangsOff(requirementDependents(db, r.requirement_id)));
  const moving = changing.filter((r) => !held.includes(r));
  if (!moving.length) return nope(held.length ? "Nothing changed: each has a draft or an expert question, so they stay questions." : `Nothing changed: ${ids.length === 1 ? "it is" : "they are"} already marked ${kindWords(i.kind, level)}.`);
  return {
    says: `Mark ${moving.length === 1 ? named(moving[0]) : count(moving.length, "requirement")} ${kindWords(i.kind, level)}${held.length ? `; ${held.length} stay${held.length === 1 ? "s" : ""} a question` : ""}`,
    shows: { requirements: moving.map(named), kind: kindWords(i.kind, level), stay: held.map(named) },
    versions: Object.assign({}, ...found.map(rowVersion)),
    from: "buyer_file",
  };
}

/** D-306: several rows' "How required" at once. A heading keeps its own. */
export function levelsPreview(db: Db, i: { rfp_id: string; requirement_ids: string[]; mandatory_level: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  if (!(Object.keys(LEVEL_WORDS) as string[]).includes(i.mandatory_level)) return nope("Choose their requirement level.");
  const ids = [...new Set(i.requirement_ids)];
  const rows = ids.map((id) => rowOf(db, i.rfp_id, id));
  if (!ids.length || rows.some((r) => !r)) return nope(NO_ROW);
  const found = rows as Requirement[];
  const headings = found.filter((r) => r.kind === "heading");
  const moving = found.filter((r) => r.kind !== "heading" && r.mandatory_level !== i.mandatory_level);
  const named_ = LEVEL_WORDS[i.mandatory_level as keyof typeof LEVEL_WORDS];
  if (!moving.length) return nope(headings.length === found.length ? "Nothing changed: headings keep their own requirement level." : `Nothing changed: ${ids.length === 1 ? "it is" : "they are"} already ${named_}.`);
  return {
    says: `Set ${moving.length === 1 ? named(moving[0]) : count(moving.length, "requirement")} to ${named_}`,
    shows: { requirements: moving.map(named), how_required: named_, before: moving.map((r) => `${named(r)}: ${LEVEL_WORDS[r.mandatory_level]}`) },
    versions: Object.assign({}, ...found.map(rowVersion)),
    from: "buyer_file",
  };
}

/** D-578: several rows' category at once. A heading keeps its own. */
export function categoriesPreview(db: Db, i: { rfp_id: string; requirement_ids: string[]; category: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  if (!(REQUIREMENT_CATEGORIES as readonly string[]).includes(i.category)) return nope("Choose a category from the list.");
  const ids = [...new Set(i.requirement_ids)];
  const rows = ids.map((id) => rowOf(db, i.rfp_id, id));
  if (!ids.length || rows.some((r) => !r)) return nope(NO_ROW);
  const found = rows as Requirement[];
  const headings = found.filter((r) => r.kind === "heading");
  const moving = found.filter((r) => r.kind !== "heading" && r.category !== i.category);
  const named_ = label(i.category);
  if (!moving.length) return nope(headings.length === found.length ? "Nothing changed: headings keep their own category." : `Nothing changed: ${ids.length === 1 ? "it is" : "they are"} already ${named_}.`);
  return {
    says: `Set ${moving.length === 1 ? named(moving[0]) : count(moving.length, "requirement")} to ${named_}`,
    shows: { requirements: moving.map(named), category: named_, before: moving.map((r) => `${named(r)}: ${label(r.category)}`) },
    versions: Object.assign({}, ...found.map(rowVersion)),
    from: "buyer_file",
  };
}

export function removePreview(db: Db, i: { rfp_id: string; requirement_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = rowOf(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(NO_ROW);
  const d = requirementDependents(db, r.requirement_id);
  const why = hangsOff(d);
  if (why) return nope(`${why} that ${d.drafts + d.sme_questions === 1 ? "depends" : "depend"} on it, so it cannot be removed.`);
  return {
    // D-545: a gate never holds a row; Remove records it as Not a gate.
    says: `Remove ${named(r)}: ${quoted(clipAtWord(rowsAsWords(r.requirement_text), 120))}${d.gate ? ". Its gate is recorded as Not a gate" : ""}`,
    shows: { requirement: named(r), text: r.requirement_text },
    versions: rowVersion(r),
    from: "buyer_file",
  };
}

/** D-352: a removed row and what it comes back as, or why it cannot. */
export function restorePreview(db: Db, i: { rfp_id: string; requirement_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const c = putBackCheck(db, i.rfp_id, i.requirement_id);
  if (!c.ok) return nope(c.why);
  const r = c.row;
  const m = c.removal.metadata as { kind: string; heading_level?: number | null };
  const word = itemWord(m.kind, m.heading_level ?? null);
  return {
    says: `Put back ${named(r)} as ${word === "Question" ? "a question" : `${/^[AEIOU]/.test(word) ? "an" : "a"} ${word.toLowerCase()}`}, where it was: ${quoted(clipAtWord(rowsAsWords(r.requirement_text), 120))}`,
    shows: { requirement: named(r), text: r.requirement_text, kind: m.kind },
    versions: rowVersion(r),
    from: "buyer_file",
  };
}

export function joinPreview(db: Db, i: { rfp_id: string; requirement_id: string; next_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = rowOf(db, i.rfp_id, i.requirement_id);
  const next = i.next_id !== i.requirement_id ? rowOf(db, i.rfp_id, i.next_id) : undefined;
  if (!r || !next) return nope(NO_ROW);
  // D-427: a heading cut from this question joins back into the question, as the page does.
  // D-564, D-569: and a pair with a heading in it, or whose next row has the work, joins as a picked pair does.
  const d = requirementDependents(db, next.requirement_id);
  if (isTitlePair(r, next) || r.kind === "heading" || next.kind === "heading" || hangsOff(d)) return joinRowsPreview(db, { rfp_id: i.rfp_id, requirement_ids: [r.requirement_id, next.requirement_id] });
  // D-407: after a kept table the next row's words start a line of their own, so the table stays one.
  const text = `${r.requirement_text.trimEnd()}${/\|\s*$/.test(r.requirement_text) ? "\n" : " "}${next.requirement_text.trim()}`;
  return {
    says: `Join ${named(next)} into ${named(r)}, so it reads: ${quoted(clipAtWord(text, 160))}${d.gate ? `. The gate on ${named(next)} is recorded as Not a gate` : ""}`,
    shows: { into: named(r), joined: named(next), text },
    versions: { ...rowVersion(r), ...rowVersion(next) },
    from: "buyer_file",
  };
}

/** D-282: the run of rows that becomes one, and what the kept row then says. */
export function joinRowsPreview(db: Db, i: { rfp_id: string; requirement_ids: readonly string[] }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const plan = planJoin(db, i);
  if (typeof plan === "string") return nope(plan);
  const { into, joined, text, sections, apart } = plan;
  const word = itemWord(into.kind, into.heading_level ?? null).toLowerCase();
  const mixed = joined.some((j) => j.kind !== into.kind);
  const keeps = mixed || apart ? `. ${named(into)} stays ${/^[aeiou]/.test(word) ? "an" : "a"} ${word}${apart ? ", the words of the others move to it, and the rows between stay where they are" : ""}` : "";
  const sent = !sections?.size ? "" : [...sections.values()].every((x) => x.to === into.requirement_id) ? `. The section sent to an expert goes with ${named(into)}` : ". The section sent to an expert goes to the heading above it";
  return {
    says: `Join ${joined.map(named).join(", ")} into ${named(into)}, so it reads: ${quoted(clipAtWord(text.replace(/\n/g, " "), 160))}${keeps}${sent}`,
    shows: { into: named(into), joined: joined.map(named), text },
    versions: Object.assign({}, rowVersion(into), ...joined.map(rowVersion)),
    from: "buyer_file",
  };
}

/** D-313: the rows that move, the heading they go under, and any heading among them that takes a new level. */
export function movePreview(db: Db, i: MoveInput): Preview {
  const plan = planMove(db, i);
  if (typeof plan === "string") return nope(plan);
  const { under, moved, levels } = plan;
  const named = (r: { requirement_id: string }) => plan.names.get(r.requirement_id)!;
  return {
    says: moveWords(plan, i),
    shows: { under: placeName(plan), place: plan.place, moved: moved.map(named), levels: levels.map(([id, from, to]) => ({ row: named(moved.find((r) => r.requirement_id === id)!), from, to })) },
    versions: Object.assign({}, ...(under ? [rowVersion(under)] : []), ...moved.map(rowVersion)),
    from: "buyer_file",
  };
}

/** D-262: says what each part becomes and which one keeps the row's work. */
export function splitPreview(db: Db, i: SplitInput): Preview {
  const named = rowNamer(db, i.rfp_id);
  const plan = planSplit(db, i);
  if (typeof plan === "string") return nope(plan);
  const { row, first, second, keeps, dependents } = plan;
  const word = (p: typeof first) => itemWord(p.kind, p.heading_level);
  const work = [hangsOff(dependents)?.replace(/^It has /, ""), row.proposed_domain_owner_id ? "its owner" : null, dependents.gate ? "its gate" : null].filter(Boolean);
  const keptPart = keeps === "first" ? first : second;
  return {
    says: `Split ${named(row)} in two: ${word(first)} ${quoted(clipAtWord(first.text, 80))}, then ${word(second).toLowerCase()} ${quoted(clipAtWord(second.text, 80))}${work.length ? `. The ${word(keptPart).toLowerCase()} keeps ${work.join(", ")}` : ""}`,
    shows: { row: named(row), first: { kind: first.kind, heading_level: first.heading_level, text: first.text }, second: { kind: second.kind, heading_level: second.heading_level, text: second.text }, keeps },
    versions: rowVersion(row),
    from: "buyer_file",
  };
}

export function formAddPreview(db: Db, i: { rfp_id: string; name: string }): Preview {
  const name = i.name.trim().replace(/\s+/g, " ");
  if (!name) return nope("Name the form or attachment first.");
  if (name.length > 200) return nope("That name is too long. Keep it under 200 characters.");
  const forms = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, i.rfp_id)).all();
  const same = forms.find((a) => normalize(a.name) === normalize(name));
  if (same) return nope(`${quoted(same.name)} is already on the list.`);
  return {
    says: `Add ${quoted(name)} to the forms and exhibits`,
    shows: { name },
    versions: { [`required_artifacts:${i.rfp_id}`]: digest(forms.map((a) => normalize(a.name)).sort()) },
  };
}

export function formRemovePreview(db: Db, i: { rfp_id: string; required_artifact_id: string }): Preview {
  const a = formOf(db, i.rfp_id, i.required_artifact_id);
  if (!a) return nope(NO_FORM);
  if (a.provided) return nope(`${quoted(a.name)} is marked provided. Clear it first, then take it off the list.`);
  return { says: `Take ${quoted(a.name)} off the list of forms and exhibits`, shows: { name: a.name }, versions: formVersion(a), from: "buyer_file" };
}

/** A person's word that a form is provided some other way (D-021), on Ask's always-human card. */
export function markProvidedPreview(db: Db, i: { rfp_id: string; required_artifact_id: string }): Preview {
  const a = formOf(db, i.rfp_id, i.required_artifact_id);
  if (!a) return nope(NO_FORM);
  if (a.provided && !a.content_item_id) return nope(`Nothing changed: ${quoted(a.name)} is already marked provided outside the library${a.provided_by ? ` by ${actorName(a.provided_by)}` : ""}.`);
  return {
    says: `Mark ${quoted(a.name)} provided outside the library${a.content_item_id ? ", in place of its library file" : ""}`,
    shows: { form: a.name },
    versions: formVersion(a),
    from: "buyer_file",
  };
}

/**
 * A person's disposition on one gate, on Ask's always-human card, which draws the Requirements page's own
 * gate form with the props the page gives it (`gateFormProps`). The page shows a gate while its requirement is on the list,
 * decided or not: a new disposition goes on the record beside the one recorded now. The system's classification is the
 * suggestion, a dashed mark the person may follow or not.
 */
export function gatePreview(db: Db, i: { rfp_id: string; gate_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const g = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, i.gate_id)).get();
  const r = g && g.rfp_id === i.rfp_id ? rowOf(db, i.rfp_id, g.requirement_id) : undefined;
  if (!g || !r) return nope(NO_GATE);
  const now = g.final_disposition !== "unresolved" ? encode("gate_disposition", g.final_disposition).label.toLowerCase() : null;
  return {
    says: `Record a decision on ${named(r)}'s ${lowerLabel(g.gate_category)} gate${now ? `, beside the ${now} recorded now,` : ""} under your name`,
    shows: { requirement: named(r), gate: label(g.gate_category), suggested: encode("gate_classification", g.system_classification).label, recorded: now },
    // The gate keeps no version: a digest of what the card read of it, and of the requirement it is on.
    versions: { [`requirement_gates:${g.gate_id}`]: digest(g.system_classification, g.final_disposition, g.decided_by, g.decided_at, g.decision_notes), ...rowVersion(r) },
    offers: { final_disposition: { suggested: suggestedDisposition(g.system_classification) } },
    form: gateFormProps(i.rfp_id, { gate_id: g.gate_id, disposition: g.final_disposition, classification: g.system_classification }),
    from: "buyer_file",
  };
}

/**
 * Upload-to-draft P2b-2: the gates Signet suggested as met, marked together under the person's name (Start's gates card).
 * Refuses what the press refuses, in its words (`suggestedGatesToMark`), and names the rows it marks.
 */
export function suggestedGatesPreview(db: Db, i: { rfp_id: string; gate_ids?: string[]; notes?: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const picked = suggestedGatesToMark(db, i);
  if (!picked.ok) return nope(picked.message);
  const rows = db.select().from(requirements).where(inArray(requirements.requirement_id, picked.rows.map((g) => g.requirement_id))).all();
  const names = rows.sort((a, b) => a.ordinal - b.ordinal).map(named);
  const shown = names.slice(0, 10).join(", ") + (names.length > 10 ? `, and ${count(names.length - 10, "more")}` : "");
  return {
    says: `Mark ${count(picked.rows.length, "gate")} Signet suggested as met under your name: ${shown}`,
    shows: { gates: picked.rows.length, rows: names, notes: i.notes?.trim() || SUGGESTED_NOTE },
    versions: Object.fromEntries([
      ...picked.rows.map((g) => [`requirement_gates:${g.gate_id}`, digest(g.system_classification, g.final_disposition, g.decided_by, g.decided_at, g.decision_notes)] as const),
      ...rows.flatMap((r) => Object.entries(rowVersion(r))),
    ]),
    from: "buyer_file",
  };
}

/** The press's Undo: the gates that still hold what it wrote go back as they were; a gate changed since stays. */
export function suggestedGatesUndoPreview(db: Db, i: { rfp_id: string; batch: string }): Preview {
  const { held, others } = pressNow(db, i.rfp_id, i.batch);
  if (!held.length) return nope(others ? "Every gate of that press was changed since, so there is nothing to put back." : "That press is already undone.");
  return {
    says: `Put back ${count(held.length, "gate")} marked met together, as they were before${others ? `. ${count(others, "gate")} changed since ${others === 1 ? "stays" : "stay"} as ${others === 1 ? "it is" : "they are"}` : ""}`,
    shows: { gates: held.length, stays: others },
    versions: Object.fromEntries(held.map((e) => [`workflow_events:${e.event_id}`, digest(e.event_id, e.new_state)] as const)),
    from: "buyer_file",
  };
}

export function attachFilePreview(db: Db, i: { rfp_id: string; required_artifact_id: string; content_item_id: string }, now: Date = new Date()): Preview {
  const a = formOf(db, i.rfp_id, i.required_artifact_id);
  if (!a) return nope(NO_FORM);
  const item = db.select({ origin: content_items.origin }).from(content_items).where(eq(content_items.content_item_id, i.content_item_id)).get();
  const doc = item?.origin === DOCUMENT_ORIGIN ? libraryDocuments(db).find((d) => d.content_item_id === i.content_item_id) : undefined;
  if (!doc) return nope("That file is not in the library. Read the form's line on Requirements for the file the library has.");
  const state = docState(doc, tsiDay(now));
  if (state === "replaced") return nope(`${doc.title} has been replaced by a newer version. Attach the current one.`);
  if (state === "expired") return nope(`${doc.title} expired on ${doc.valid_through}. The renewed file has to be in the library first.`);
  if (a.provided && a.content_item_id === doc.content_item_id) return nope(`Nothing changed: ${doc.title} is already attached.`);
  return {
    says: `Attach ${doc.title} for ${quoted(a.name)}${a.provided ? `, in place of what is there now` : ""}`,
    shows: { form: a.name, file: doc.title, valid_through: doc.valid_through, replaces: a.provided ? (a.content_item_id ?? "marked provided") : null },
    versions: { ...formVersion(a), [`content_items:${doc.content_item_id}`]: digest(doc.title, doc.valid_through, doc.trust_status) },
    from: "buyer_file",
  };
}

/** D-419: the RFP exhibit a person chose as a buyer's exhibit's file. Refuses what the act refuses, in its words. */
export function chooseFilePreview(db: Db, i: { rfp_id: string; required_artifact_id: string; exhibit_id: string }): Preview {
  const a = formOf(db, i.rfp_id, i.required_artifact_id);
  if (!a) return nope(NO_FORM);
  if (a.kind !== "document") return nope(`${a.name} is not an exhibit. Move it to Exhibits first.`);
  const held = holdsCopy(db, a);
  if (held) return nope(held);
  const ex = db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, i.exhibit_id)).get();
  if (!ex || ex.rfp_id !== i.rfp_id || ex.taken_off_at) return nope("That file is not on this RFP's Exhibits. Read the RFP's Exhibits for the files it has, and ask which one.");
  const file = db.select({ name: exhibit_versions.name }).from(exhibit_versions).where(eq(exhibit_versions.version_id, ex.version_id)).get()?.name ?? "the file";
  if (a.provided && a.exhibit_id === ex.exhibit_id) return nope(`Nothing changed: ${file} already goes out for ${a.name}.`);
  return {
    says: `Send ${file} as the file for ${quoted(a.name)}${a.provided ? ", in place of what is there now" : ""}`,
    shows: { exhibit: a.name, file, replaces: a.provided ? (a.exhibit_id ?? a.content_item_id ?? "marked provided") : null },
    versions: { ...formVersion(a), [`rfp_exhibits:${ex.exhibit_id}`]: digest(ex.version_id, ex.taken_off_at) },
    from: "buyer_file",
  };
}

export function clearPreview(db: Db, i: { rfp_id: string; required_artifact_id: string }): Preview {
  const a = formOf(db, i.rfp_id, i.required_artifact_id);
  if (!a) return nope(NO_FORM);
  if (!a.provided) return nope(`Nothing changed: ${quoted(a.name)} is not marked provided.`);
  return {
    says: `Clear ${quoted(a.name)}, marked provided${a.provided_by ? ` by ${actorName(a.provided_by)}` : ""}`,
    shows: { form: a.name, provided_by: a.provided_by ? actorName(a.provided_by) : null, provided_at: a.provided_at },
    versions: formVersion(a),
    from: "buyer_file",
  };
}

export function attachPeoplePreview(db: Db, i: { rfp_id: string; required_artifact_id: string; content_item_ids: string[] }): Preview {
  const a = formOf(db, i.rfp_id, i.required_artifact_id);
  if (!a) return nope(NO_FORM);
  const kind = personnelKind(a.name);
  if (!kind) return nope(`${quoted(a.name)} does not ask for resumes or bios.`);
  const ids = [...new Set(i.content_item_ids)];
  if (!ids.length) return nope("Choose at least one person, by the file id Requirements lists for them.");
  const allowed = new Map(currentFiles(db, kind).map((d) => [d.content_item_id, d] as const));
  const files = ids.map((id) => allowed.get(id));
  if (files.some((f) => !f)) return nope(`One of those is not a current ${kind} of someone at TSI. Read the form's line on Requirements again for the files on record.`);
  const people = (files as NonNullable<(typeof files)[number]>[]).map((f) => f.person ?? f.title);
  return {
    says: `Attach the ${plural(people.length, kind)} of ${people.join(", ")} for ${quoted(a.name)}`,
    shows: { form: a.name, people, files: (files as NonNullable<(typeof files)[number]>[]).map((f) => f.title) },
    versions: { ...formVersion(a), [`content_items:${[...ids].sort().join(",")}`]: digest(files.map((f) => [f!.content_item_id, f!.title, f!.trust_status])) },
    // The people a resume names, and its title, are its document's until someone reviews it.
    from: "buyer_file",
  };
}

/** D-545: what a read past scanned pages still being read adds to its card. */
const scansAfter = (db: Db, rfp_id: string, anyway: boolean | null | undefined, file?: string) =>
  anyway && scanReadWaiting(db, rfp_id, file) ? ". Some scanned pages are still being read, and Signet reads their requirements when they finish" : "";

export function rereadPreview(db: Db, i: { rfp_id: string; anyway?: boolean | null }): Preview {
  const refusal = rereadRefusal(db, i.rfp_id, undefined, { anyway: !!i.anyway });
  if (refusal) return nope(refusal);
  const jobs = (["reread", "extraction", "inventory"] as const).map((k) => latestStepJob(db, i.rfp_id, k));
  if (jobs.some(isJobLive)) return nope("The files are being read now. Read again once that finishes.");
  const rows = db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, i.rfp_id)).all();
  const touched = touchedRequirementIds(db, i.rfp_id);
  const kept = rows.filter((r) => touched.has(r.id)).length;
  const replaced = rows.length - kept;
  return {
    says: `Read the RFP's files again: ${count(replaced, "requirement")} nobody worked on would be read again, and ${count(kept, "requirement")} people worked on stay${scansAfter(db, i.rfp_id, i.anyway)}`,
    shows: { replaced, kept },
    versions: { [`requirements:${i.rfp_id}`]: digest(rows.map((r) => r.id).sort(), [...touched].sort(), jobs.map((j) => j?.job_id ?? null)) },
  };
}

/** Read this file: what the file's type calls for, and what stays. The refusals are the plan's, in its words. */
export function readFilePreview(db: Db, i: { rfp_id: string; package_item_id: string; anyway?: boolean | null }): Preview {
  const plan = readFilePlan(db, i.rfp_id, i.package_item_id, { anyway: !!i.anyway });
  if (plan.refusal) return nope(plan.refusal);
  const jobs = (["reread", "extraction", "inventory"] as const).map((k) => latestStepJob(db, i.rfp_id, k));
  if (jobs.some(isJobLive)) return nope("The files are being read now. Read this file once that finishes.");
  const file = db.select({ a: package_items.original_filename, b: package_items.normalized_display_name }).from(package_items).where(eq(package_items.package_item_id, i.package_item_id)).get();
  const name = file?.a ?? file?.b ?? "the file";
  if (plan.kind === "addendum")
    return {
      says: `Read ${quoted(name)} as an addendum, for the buyer's answers and any new questions. The requirements on the list stay as they are`,
      shows: { file: name, read: "addendum" },
      versions: { [`package_items:${i.package_item_id}`]: digest(name, jobs.map((j) => j?.job_id ?? null)) },
      from: "buyer_file",
    };
  const rows = rowsFromFile(db, i.rfp_id, i.package_item_id);
  const touched = touchedRequirementIds(db, i.rfp_id);
  const replaced = rows.filter((id) => !touched.has(id)).length;
  return {
    says: `Read ${quoted(name)} again for requirements: ${count(replaced, "requirement")} that came only from it and nobody worked on would be read again. Every other requirement stays${scansAfter(db, i.rfp_id, i.anyway, i.package_item_id)}`,
    shows: { file: name, read: "requirements", replaced, kept: rows.length - replaced },
    versions: { [`package_items:${i.package_item_id}`]: digest(name, [...rows].sort(), [...touched].filter((id) => rows.includes(id)).sort(), jobs.map((j) => j?.job_id ?? null)) },
    from: "buyer_file",
  };
}

export function coveragePreview(db: Db, i: { rfp_id: string }): Preview {
  const questions = db
    .select({ id: requirements.requirement_id })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, i.rfp_id), eq(requirements.kind, "question"), ne(requirements.status, REMOVED_STATUS)))
    .all();
  if (!questions.length) return nope("There are no questions to read the library against yet.");
  const job = latestStepJob(db, i.rfp_id, "coverage");
  if (isJobLive(job)) return nope("The library is being read against the questions now. Its read shows on Requirements when it is back.");
  const last = latestCoverage(db, i.rfp_id);
  return {
    says: `${last ? "Read the library again" : "Read the library"} against the RFP's ${count(questions.length, "question")}`,
    shows: { questions: questions.length, last_read: last?.at ?? null },
    versions: { [`requirements:${i.rfp_id}`]: digest(questions.map((q) => q.id).sort(), last?.at ?? null, job?.job_id ?? null) },
  };
}


/** D-209: making a question, an instruction or (D-284) boilerplate a gate by hand. D-584: in the group the person chose. */
export function gateMarkPreview(db: Db, i: { rfp_id: string; requirement_id: string; department_id?: string | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = rowOf(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(NO_ROW);
  const dept = i.department_id ? choosableDepartment(db, i.department_id) : null;
  if (typeof dept === "string") return nope(dept);
  if (!GATEABLE_KINDS.includes(r.kind)) return nope(NOT_GATEABLE);
  const had = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, r.requirement_id)).get();
  if (had && had.final_disposition !== "not_a_gate") return nope(`${named(r)} is already a gate. Record its decision on the gate.`);
  // D-240: a gate recorded Not a gate opens again, in its own category. D-578: a new one takes the row's.
  const category = had?.gate_category ?? r.category;
  const group = dept ? `, department ${dept.name}` : "";
  return {
    says: had
      ? `Make ${named(r)} a gate again${group}: it was recorded Not a gate, and opens until someone records its decision`
      : `Make ${named(r)} a gate${group}, open until someone records its decision`,
    shows: { requirement: named(r), gate: label(category), ...(dept ? { group: dept.name } : {}) },
    versions: had ? { ...rowVersion(r), ...gateVersion(had) } : rowVersion(r),
    from: "buyer_file",
  };
}

const gateWithRow = (db: Db, rfp_id: string, gate_id: string) => {
  const g = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, gate_id)).get();
  const r = g && g.rfp_id === rfp_id ? rowOf(db, rfp_id, g.requirement_id) : undefined;
  return g && r ? { g, r } : null;
};
const gateVersion = (g: typeof requirement_gates.$inferSelect) => ({ [`requirement_gates:${g.gate_id}`]: digest(g.gate_category, g.system_classification, g.final_disposition, g.decided_by, g.decided_at, g.decision_notes) });

/** D-584: the group that answers one or many gates. */
export function gateGroupPreview(db: Db, i: { rfp_id: string; gate_ids: string[]; department_id: string | null }): Preview {
  const dept = i.department_id ? choosableDepartment(db, i.department_id) : null;
  if (typeof dept === "string") return nope(dept);
  const found = [...new Set(i.gate_ids)].map((id) => gateWithRow(db, i.rfp_id, id));
  if (!found.length || found.some((f) => !f)) return nope("A selected gate is no longer on this RFP. Reload and try again.");
  const named = rowNamer(db, i.rfp_id);
  const all = found as Array<{ g: typeof requirement_gates.$inferSelect; r: Requirement }>;
  const moving = all.filter(({ g, r }) => r.status !== REMOVED_STATUS && g.final_disposition !== "not_a_gate" && (g.department_id ?? null) !== (dept?.department_id ?? null));
  if (!moving.length) return nope(dept ? `Nothing changed: ${all.length === 1 ? "it is" : "they are"} in ${dept.name} already.` : "Nothing changed: nobody chose a department for these gates.");
  const who = moving.length === 1 ? `the gate on ${named(moving[0]!.r)}` : count(moving.length, "gate");
  return {
    says: dept ? `Make ${dept.name} the department for ${who}` : `Put Signet's suggested department back on ${who}`,
    shows: { gates: moving.map(({ r }) => named(r)), group: dept?.name ?? "Signet's suggestion" },
    versions: Object.assign({}, ...moving.map(({ g }) => ({ [`requirement_gates:${g.gate_id}:group`]: digest(g.department_id) }))),
    from: "buyer_file",
  };
}

/** D-209: taking a gate a person made off again. */
export function gateUnmarkPreview(db: Db, i: { rfp_id: string; gate_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const found = gateWithRow(db, i.rfp_id, i.gate_id);
  if (!found) return nope(NO_GATE);
  const why = removable(db, found.g);
  if (why) return nope(why);
  return {
    says: `Take ${named(found.r)} off the gates`,
    shows: { requirement: named(found.r), gate: label(found.g.gate_category) },
    versions: { ...gateVersion(found.g), ...rowVersion(found.r) },
    from: "buyer_file",
  };
}

/** D-243: where one heading's or question's answer goes. */
export function destinationPreview(db: Db, i: { rfp_id: string; requirement_id: string; destination: string | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = rowOf(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(NO_ROW);
  if (r.kind !== "heading" && r.kind !== "question") return nope("Only a heading or a question has a place its answer goes.");
  const after = i.destination || null;
  const fileRefused = r.kind === "question" && r.response_type === "file_upload" ? fileRowRefusal(after) : null;
  if (fileRefused) return nope(fileRefused);
  if (after !== null && !isDestination(after)) return nope(`Choose where it goes: ${ANSWER_DESTINATION.map((d) => DESTINATION_WORDS[d]).join(", ")}.`);
  if (after === r.destination) return nope(after ? `Nothing changed: it already goes in ${placeInSentence(after)}.` : "Nothing changed: nobody had set where it goes.");
  return {
    says: after ? `Send ${named(r)}${r.kind === "heading" ? " and the questions under it" : ""} to ${placeInSentence(after)}` : `Give ${named(r)} back its heading's place`,
    shows: { requirement: named(r), before: r.destination ? DESTINATION_WORDS[r.destination] : null, after: after ? DESTINATION_WORDS[after] : null },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.destination, r.kind, r.response_type, r.status) },
    from: "buyer_file",
  };
}

/** D-532: where the picked headings' and questions' answers go, in one press. */
export function destinationRowsPreview(db: Db, i: { rfp_id: string; requirement_ids: string[]; destination: string | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const after = i.destination || null;
  if (after !== null && !isDestination(after)) return nope(`Choose where they go: ${ANSWER_DESTINATION.map((d) => DESTINATION_WORDS[d]).join(", ")}.`);
  const plan = planRows(db, i.rfp_id, i.requirement_ids, after);
  // As the act does: a row removed since is skipped, and only a press that changes nothing is refused.
  if (!plan.change.length) return nope(plan.gone && !plan.already && !plan.file && !plan.noPlace ? NO_ROW : `Nothing changed: each of those rows ${after ? "already goes there" : "had no place of its own"}, takes a file, or is not a heading or a question.`);
  const what = plan.change.length === 1 ? named(plan.change[0]) : count(plan.change.length, "row");
  return {
    says: after ? `Send ${what} to ${placeInSentence(after)}` : `Give ${what} back ${plan.change.length === 1 ? "its" : "their"} heading's place or the suggestion`,
    shows: { requirements: plan.change.length, unchanged: new Set(i.requirement_ids).size - plan.change.length, after: after ? DESTINATION_WORDS[after] : null },
    versions: { [`requirements:${i.rfp_id}:destinations`]: digest(plan.change.map((r) => [r.requirement_id, r.destination, r.kind, r.response_type, r.status])) },
    from: "buyer_file",
  };
}

/** D-261: how one heading prints in the Word response, or back to the suggestion. */
export function headingPrintPreview(db: Db, i: { rfp_id: string; requirement_id: string; print: string | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = rowOf(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(NO_ROW);
  if (r.kind !== "heading") return nope("Only a heading has a place in the proposal. Mark the row a heading first.");
  const after = i.print || null;
  if (after !== null && !isHeadingPrint(after)) return nope(`Choose where it goes: ${HEADING_PRINT.map((p) => PRINT_WORDS[p]).join(", ")}.`);
  if (after === r.heading_print) return nope(after ? `Nothing changed: it is already ${PRINT_WORDS[after].toLowerCase()}.` : "Nothing changed: nobody had set where it goes.");
  return {
    says: after ? (after === "hidden" ? `Leave ${named(r)} out of the proposal` : `Put ${named(r)} ${PRINT_WORDS[after].toLowerCase()}`) : `Give ${named(r)} back its suggested place in the proposal`,
    shows: { requirement: named(r), before: r.heading_print ? PRINT_WORDS[r.heading_print] : null, after: after ? PRINT_WORDS[after] : null },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.heading_print, r.kind, r.status) },
    from: "buyer_file",
  };
}

/** D-342: whether a question's words print above its answer in the Word response. */
export function questionPrintPreview(db: Db, i: { rfp_id: string; requirement_id: string; print: boolean }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = questionRow(db, i.rfp_id, i.requirement_id);
  if (typeof r === "string") return nope(r);
  if (printsQuestion(r) === i.print) return nope(alreadySaid(i.print));
  return {
    says: i.print ? `Include the words of ${named(r)} in the response, above its answer` : `Leave the words of ${named(r)} out of the response; only its answer is included, in its place`,
    shows: { requirement: named(r), before: printsQuestion(r), after: i.print },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.question_print, r.kind, r.status) },
  };
}

/** D-243: the suggested places, confirmed for the rows given or all of them. */
export function destinationsConfirmPreview(db: Db, i: { rfp_id: string; requirement_ids?: string[] | null }): Preview {
  const all = destinations(db, i.rfp_id);
  const picked = i.requirement_ids?.length ? i.requirement_ids : null;
  if (picked?.some((id) => !all.has(id))) return nope("A requirement picked is no longer on the list, or is not a heading or a question. Read Requirements again for its id.");
  const waiting = waitingCount(all);
  if (!waiting) return nope("Nothing to confirm: every place here was already set by a person.");
  const ids = [...all.entries()].filter(([, d]) => d.from === "suggested").map(([id]) => id).sort();
  return {
    says: picked ? `Confirm where the answers go for ${count(picked.length, "row")} picked` : `Confirm where ${count(waiting, "answer goes", "answers go")}, as suggested`,
    shows: { waiting },
    versions: { [`requirements:${i.rfp_id}:destinations`]: digest(ids) },
  };
}

/** D-248: read where the RFP's instructions say answers go. Refused while the files are being read, or with no instruction to read. */
export function destinationsReadPreview(db: Db, i: { rfp_id: string }): Preview {
  const jobs = (["reread", "extraction", "inventory"] as const).map((k) => latestStepJob(db, i.rfp_id, k));
  if (jobs.some(isJobLive)) return nope("The files are being read now. Read the instructions once that finishes.");
  const rows = db
    .select({ id: requirements.requirement_id, kind: requirements.kind, text: requirements.requirement_text, status: requirements.status })
    .from(requirements)
    .where(eq(requirements.rfp_id, i.rfp_id))
    .all()
    .filter((r) => r.status !== REMOVED_STATUS);
  const said = rows.filter((r) => r.kind === "instruction");
  if (!said.length) return nope("The RFP has no instructions on its list to read. Mark the rows that are instructions first.");
  if (!rows.some((r) => r.kind === "heading" || r.kind === "question")) return nope("There are no headings or questions to place yet.");
  return {
    says: `Read the RFP's ${count(said.length, "instruction")} for where its answers go`,
    shows: { instructions: said.length },
    versions: { [`requirements:${i.rfp_id}:instructions`]: digest(said.map((r) => `${r.id}:${r.text}`).sort()) },
  };
}

/** D-402: the "Select one" rows that become one gate: the first keeps its gate and every choice; the others are recorded Not a gate. */
export function oneGatePreview(db: Db, i: { rfp_id: string; requirement_ids: readonly string[] }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const planned = planOneGate(db, i);
  if (!planned.ok) return nope(planned.message);
  const { kept, keptGate, others } = planned.plan;
  return {
    says: oneGateSentence(planned.plan).replace(/\.$/, ""),
    shows: { gate: `${named(kept)} ${choiceWords(kept.requirement_text)}`, choices: others.map((o) => `${named(o.row)} ${choiceWords(o.row.requirement_text)}`).join("; ") },
    versions: Object.assign({}, gateVersion(keptGate), ...others.map((o) => gateVersion(o.gate))),
    from: "buyer_file",
  };
}

/** D-402: a one-gate group made separate gates again, while no expert is asked about it. */
export function separateGatesPreview(db: Db, i: { rfp_id: string; gate_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const found = gateWithRow(db, i.rfp_id, i.gate_id);
  if (!found) return nope("That gate is gone. Reload and try again.");
  const n = found.g.choice_requirement_ids?.length ?? 0;
  if (!n) return nope("This gate has no choices to make into gates again.");
  return {
    says: `Make ${named(found.r)} and its ${n - 1} choices ${n} gates again, each open until someone records its decision`,
    shows: { gate: named(found.r), gates: String(n) },
    versions: gateVersion(found.g),
    from: "buyer_file",
  };
}

/**
 * D-401: an expert's file put in the bid for the form the person chose, on Ask's always-human card. The
 * file's name came from outside TSI, so the card marks it so.
 */
export function expertCopyPreview(db: Db, i: { rfp_id: string; expert_file_read_id: string; required_artifact_id: string }): Preview {
  const check = copyCheck(db, i);
  if (!check.ok) return nope(check.message);
  const { file, form } = check;
  return {
    says: `Put ${quoted(file.file_name)} in the bid as ${quoted(form.name)}: add it to Exhibits and mark the form provided`,
    shows: { file: file.file_name, form: form.name },
    versions: { ...formVersion(form), [`expert_file_reads:${file.expert_file_read_id}`]: digest(file.status, file.sent_at, file.checksum) },
    from: "expert_reply",
  };
}

/** D-524 PR 2: the rows the buyer's new version dropped that Remove from the list would remove, each with what is on it. */
export function takeOffDroppedPreview(db: Db, i: { rfp_id: string; requirement_ids: string[] }): Preview {
  const p = takeOffPreview(db, i);
  if (!p.ok) return nope(p.message);
  const stake = atStake(p.rows);
  const told = whoIsTold(p.rows);
  return {
    says: `Remove ${count(p.rows.length, "question")} the buyer's new version does not ask from the list.${stake ? ` ${stake}` : ""}${told ? ` ${told}` : ""} The drafts stay, and Put back brings each back.`,
    shows: { rows: p.rows.map((r) => ({ label: r.label, text: clipAtWord(rowsAsWords(r.text), 120), answer: r.answer, questions: r.questions })) },
    versions: { [`requirements:${i.rfp_id}:dropped`]: digest(p.rows.map((r) => [r.id, r.answer, r.questions])) },
    from: "buyer_file",
  };
}

/** Upload-to-draft P2: one press marking each group of rows as its own kind (Start's "not questions" card). */
export function kindsEachPreview(db: Db, i: { rfp_id: string; marks: ReadonlyArray<{ kind: string; requirement_ids: string[] }> }): Preview {
  const each = i.marks.filter((m) => m.requirement_ids.length).map((m) => kindsPreview(db, { rfp_id: i.rfp_id, requirement_ids: m.requirement_ids, kind: m.kind, heading_level: m.kind === "heading" ? 1 : null }));
  const ok = each.filter((p): p is ActionPreview => !("code" in p));
  if (!ok.length) return each[0] ?? nope(NO_ROW);
  return { says: ok.map((p) => p.says).join("; "), shows: { marks: ok.map((p) => p.shows) }, versions: Object.assign({}, ...ok.map((p) => p.versions)), from: "buyer_file" };
}
