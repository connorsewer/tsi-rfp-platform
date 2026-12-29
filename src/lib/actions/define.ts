import { z } from "zod";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import { askActsOn } from "@/lib/ask/flag";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { getDb, type Db } from "@/lib/domain/db";
import type { UntrustedSource } from "@/lib/ask/untrusted";
import type { SourceQuote } from "./wording";
import type { Principal } from "./principal";
import { once } from "./calls";
import type { ActionRefusal } from "./refusal";
import { refusal } from "./refusals";
import { rfpRefusal } from "./rfp-gate";

/** Every act is defined once here; the button, Ask and an outside agent all run it through `runAction`. */

/** D-181: `do` runs; `show` is a proposal the person accepts; `confirm` is an always-human act on a card the person presses; `line` has no tool. */
export type ActionClass = "do" | "show" | "confirm" | "line";

/** Whether an act run on the server can be reversed by an appended event. D-100's hold is the button's own, on the device. */
export type UndoKind = "reversed" | "none";

/** D-488: the act that takes back an act Undo cannot reverse, or what left Signet when nothing can. */
export type WayBack = { readonly act: string } | { readonly outside: string };

/** Who may run it (D-536, `lib/auth/may`): anyone who edits, or a super admin alone. */
export type { Who } from "@/lib/auth/may";
import type { Who } from "@/lib/auth/may";
import { mayRun } from "@/lib/auth/may";

export interface ActionContext {
  db: Db;
  principal: Principal;
  /** The gateway a proposing act's model calls go through: the app's, unless an eval run stores or replays them. */
  gateway?: AiGateway;
  /**
   * The person who made a card pressed it, so a link the act makes may come back to their browser,
   * as at the act's button. Set only by `press`; read through `seesLink`, never from `via`.
   */
  forPerson?: true;
}

/**
 * Whether what an act returns may hold a link for the person: a person at the act's own button, or the maker of an Ask card
 * pressing it (`forPerson`). Token stripping and every act that words its result for the button ask this one question.
 */
export const seesLink = (ctx: Pick<ActionContext, "principal" | "forPerson">): boolean => ctx.principal.via === "button" || ctx.forPerson === true;

/**
 * D-181 rule 12: a field of a confirm act only the person fills, on its always-human card. Ask's tool never
 * takes it, a card is never made holding it, and the press brings it in the person's own words or picked from `reasons`.
 */
export interface PersonField<K extends string = string> {
  readonly name: K;
  /** What the card's field is called: "What the owners should check". */
  readonly label: string;
  /**
   * How the card asks for it: one line, a few lines of words (the default), one item per line (`lines`, sent as a list), a
   * number, a box the person ticks (`check`), one of its options with nothing selected (`choice`, 2b), any of them, none
   * ticked (`picks`, sent as a list), or a list the person unchecks (`leave_out`).
   */
  readonly kind?: PersonKind;
  /** The act can't run without it; else it may be left empty. A field asked only `when` is required only while it's asked. */
  readonly required?: true;
  /** A short list in code the person may pick from instead of typing; the record says which they did (`rationale_from`). */
  readonly reasons?: readonly string[];
  /** A choice's options, in its page's order. A choice whose options depend on the record (people, RFPs) takes them from the preview's `offers`. */
  readonly options?: readonly PersonOption[];
  /**
   * Asked only while another of the person's fields holds one of `is` ("Routed to" once the outcome is routed), or, with
   * `differs`, once that choice differs from the app's suggestion (the page's "why it differs"). Neither is sent otherwise.
   */
  readonly when?: { readonly field: K; readonly is?: readonly string[]; readonly differs?: true };
  /**
   * The card suggests the name of what its wording came from (a file's name and place, a
   * library entry's title; nothing for the person's own message), never Ask's text. The field itself stays the person's.
   */
  readonly fromSource?: true;
  /**
   * D-435: a required choice's thing in plain words ("line of business"), so a press with nothing chosen says "Choose a line of
   * business, then press the button again." on the card, under the field.
   */
  readonly noun?: string;
}

export type PersonKind = "line" | "words" | "lines" | "number" | "check" | "choice" | "picks" | "leave_out";

/** One option of a choice on an always-human card, as its page names it. */
export interface PersonOption {
  readonly value: string;
  readonly label: string;
  /** One line under it on the page: what picking it does. */
  readonly hint?: string;
}

/**
 * One of the person's fields as things stand when the card is drawn, from the preview: a choice's options
 * drawn from the record, the app's own suggestion where its page shows one (a dashed mark, never selected), and whether
 * the field is asked at all (a kick-off waiver only when the kick-off answers are missing).
 */
export interface PersonOffer {
  readonly options?: readonly PersonOption[];
  readonly suggested?: string | null;
  /** False leaves the field off the card, so it is never sent. */
  readonly asked?: boolean;
  /** For a field not asked, the one sentence the card says in its place: "They go at the end of the answer." */
  readonly told?: string;
  /**
   * Picks the page counts as agreeing with the suggestion though they aren't it, such as a tier already assigned: a field
   * asked when the pick `differs` isn't asked for these.
   */
  readonly agrees?: readonly string[];
}

/**
 * What a proposing act returns: the change it proposed, waiting for a person in
 * the one review, or what it left alone and why, in the app's words. `label` names the answer as
 * the page does ("3.2").
 */
export type ProposeResult =
  /** `unsaid`: what the drafter flagged its new words do not settle (its open questions on this run), so Ask never says the ask went in. */
  | { proposed: { change_id: string; label: string; unsaid?: string[] } }
  | { left: { label: string; why: string } };

/**
 * What an act's card shows before anyone presses it, and what it read to
 * show it. A press draws the preview again and refuses `moved_on` when any version has moved.
 */
export interface ActionPreview {
  /** One plain sentence: what pressing does ("Assign 3.2 to Neil Brooks"). */
  says: string;
  /** The before and after, in the act's own shape, for the card to draw. */
  shows?: unknown;
  /** Each record read, as "table:id", at its version, or a digest of the fields read when its table keeps none (`./preview`). */
  versions: Record<string, number | string>;
  /** Where words in `says` came from when nobody at TSI wrote them (a form's name is the buyer's), so Ask reads them labelled. */
  from?: UntrustedSource;
  /**
   * An always-human card's fields as the records stand, by field (`PersonOffer`). Drawn from the context
   * alone, as `says` is; never stored as a value and never read by the model.
   */
  offers?: Readonly<Record<string, PersonOffer>>;
  /** Plain lines the card shows above "Records as": how the app reads what Ask was given (D-422, a heading too long to be one). Drawn from the context alone. */
  told?: readonly string[];
  /** The props the page's own form takes (`ActionDef.form`), drawn as its page draws them, for the card to draw that form. */
  form?: Readonly<Record<string, unknown>>;
  /**
   * Words the act's own record already holds that its wording comes from (an addendum's quote,
   * the reader's passage for a field), drawn beside Ask's wording. Read from the record, never from the input.
   */
  quotes?: readonly SourceQuote[];
}

interface ActBase<S extends z.ZodType, R> {
  /** The registry key, and the tool's name later: letters, digits and underscores. */
  readonly name: string;
  /** What the act is called, for cards and the record. */
  readonly title: string;
  /**
   * What the act does, in one plain sentence ("Gives a plan task to a person, or back to its role."):
   * the words Ask's tool for it carries. Every act with a door, every class but the
   * line, has one (`define.test.ts`). The input's own `.describe()`s say where each id is found.
   */
  readonly describe?: string;
  readonly who: Who;
  /** Only reopen, debrief and outcome work on a closed RFP (D-181). */
  readonly closedOk?: true;
  readonly input: S;
  /**
   * The RFP the act changes, for the closed check and the practice check (D-181, D-132). An input with an `rfp_id`
   * names it without this; write it only when the RFP comes from another field.
   */
  rfp?(input: z.output<S>): string;
  /** The pages the act changes, refreshed after it runs. Defaults to the RFP's pages. */
  refresh?(input: z.output<S>): string[];
  /**
   * The act's card: what pressing it does and the versions it read. A card can't be made without one.
   * It refuses, in the one shape, when there is nothing to show: the record is gone, or the act would
   * change nothing. Drawn again at the press, where a refusal reads as `moved_on`. It reads and never
   * writes; it may wait on a read (Draft all's cost estimate).
   */
  preview?(input: z.output<S>, ctx: ActionContext): ActionPreview | ActionRefusal | Promise<ActionPreview | ActionRefusal>;
  /**
   * D-398: a press that records nothing itself for this input (the file it hands over records when it downloads), so the
   * decided card's line names no one as having recorded it.
   */
  readonly pressRecordsNothing?: (input: Record<string, unknown>) => boolean;
  /**
   * Input only a person at the act's own button sends: a check on the parsed input that
   * refuses every other caller, Ask, an outside agent and a background run alike. It runs in
   * `checkAction`, so a card is never made for that input and no press or run gets past it.
   */
  readonly buttonOnly?: (input: z.output<S>) => ActionRefusal | undefined;
  /** The input fields a person may change on the card before pressing; every other field is fixed. */
  readonly editable?: readonly (keyof z.output<S> & string)[];
  /**
   * Keys of the result only the person at the act's own button gets, beside the token keys
   * (`TOKEN_KEYS`): the drafter's question an expert sheet goes on with is the button's, so
   * Ask and an outside agent never read the drafter's body. `runAction` strips them for every other caller.
   */
  readonly buttonResult?: readonly string[];
  run(input: z.output<S>, ctx: ActionContext): R | Promise<R>;
}

interface ConfirmFields<S extends z.ZodType> {
  /**
   * A confirm act's person fields, in the order its card asks for them; an empty list when the press alone is
   * the person's word. A confirm act that declares them goes on Ask's always-human card (`confirmable`, `./cards`).
   */
  readonly person?: readonly PersonField<keyof z.output<S> & string>[];
  /**
   * The input field holding the records an act over several takes (a packet's entries), so its card lists each one and the
   * person can uncheck any before pressing. The press only ever takes some away.
   */
  readonly items?: keyof z.output<S> & string;
  /**
   * The page's own form the always-human card draws for the person's
   * fields, with the props its preview draws (`ActionPreview.form`): the pursue decision's, a library trust decision's or a
   * gate's. Every other confirm act's card draws the generic fields from `person`.
   */
  readonly form?: PersonForm;
  /**
   * A confirm act's fields whose words are the record (an expert's answer, a field's value, a
   * fact's), in the order its card shows them. Ask may word them from a record it read, and names that record; the card shows
   * Ask's wording beside the source's own words (`SourceQuote`, read from the record), and the person may change it before
   * pressing. Never a reason: a reason is a person field.
   */
  readonly wording?: readonly WordingField<keyof z.output<S> & string>[];
  /**
   * The act's own record holds the words its wording comes from (its preview's `quotes`: an addendum's quote, the reader's
   * passage for a field, a proposal's sources), so Ask names no `source` for it (2c, review addition 1).
   */
  readonly ownSource?: true;
  /**
   * D-421: the wording's only source is the person's own message on the card's turn, never a record Ask read, and the
   * words must be theirs as they wrote them, trimmed at most. Such an act is never filed for a person by an outside agent.
   */
  readonly messageOnly?: true;
  /**
   * D-451: a confirm act whose record a person can change again on its own page (a row's spreadsheet mark), though no
   * Undo takes it back. Its always-human card says this in place of "Cannot be undone", which would be untrue.
   */
  readonly changeable?: string;
}

type Without<T> = { readonly [K in keyof T]?: never };

/** An act Undo this turn reverses has no way back and no lasting consequence; one it cannot reverse may name both. */
type UndoShape =
  | { readonly undo: "reversed"; readonly back?: never; readonly lasting?: never }
  | {
      readonly undo: "none";
      /**
       * What stays once a do act with no reverse has run, the consequence its card names beside "Can't
       * be undone": "The plan's tasks and milestones are replaced." Every such act has one
       * (`define.test.ts`); an act Undo this turn reverses has none. A confirm act may say one too, for its
       * always-human card (step 3), when its run changes more than the record a person vouches for.
       */
      readonly lasting?: string;
      /**
       * D-488: what a person does about a do or confirm act Undo this turn cannot reverse, since nothing
       * is final until the RFP is sent. `act` names the registered act that undoes or changes it (the act
       * itself where recording again replaces the record), which anyone who may run this act may run too;
       * `outside` says, in one plain sentence, what left Signet and so cannot be called back.
       * `way-back.test.ts` holds every such act to one of the two, or to the list of gaps (`undo-gaps.ts`).
       */
      readonly back?: WayBack;
    };

/** D-617: an act is one of four classes, and each carries only the fields its class may (`define.types.test.ts`). */
export type DoAct<S extends z.ZodType = z.ZodType, R = unknown> = ActBase<S, R> &
  Without<ConfirmFields<S>> &
  UndoShape & { readonly class: "do"; readonly proposes?: never; readonly toastOnly?: never };

export type ConfirmAct<S extends z.ZodType = z.ZodType, R = unknown> = ActBase<S, R> &
  ConfirmFields<S> &
  UndoShape & { readonly class: "confirm"; readonly proposes?: never; readonly toastOnly?: never };

export type ShowAct<S extends z.ZodType = z.ZodType, R = unknown> = ActBase<S, R> &
  Without<ConfirmFields<S>> & { readonly class: "show"; readonly toastOnly?: never; readonly back?: never; readonly lasting?: never } & (
    | {
        /**
         * A show act whose run changes nothing but proposes words, a proposed change
         * a person reads, can edit, and accepts or rejects in the one review (D-178). Ask calls it as it
         * calls a read, through the same door as every act; it never goes on a card, because the proposal
         * is already the thing a person decides. Only a show act with no reverse, no lasting consequence
         * and no preview may say so (`defineAction`), and its run returns a `ProposeResult`.
         */
        readonly proposes?: true;
        readonly undo: "none";
        readonly preview?: never;
      }
    | { readonly proposes?: never; readonly undo: UndoKind }
  );

export type LineAct<S extends z.ZodType = z.ZodType, R = unknown> = ActBase<S, R> &
  Without<ConfirmFields<S>> & {
    readonly class: "line";
    /**
     * A line act that is only the Undo on one press's toast (D-262): Ask's "Who does it" leaves it out,
     * since nobody asks for it by name and Ask's own Undo this turn covers the act it takes back.
     */
    readonly toastOnly?: true;
    readonly undo: UndoKind;
    readonly proposes?: never;
    readonly back?: never;
    readonly lasting?: never;
  };

export type ActionDef<S extends z.ZodType = z.ZodType, R = unknown> = DoAct<S, R> | ConfirmAct<S, R> | ShowAct<S, R> | LineAct<S, R>;

/** One field of an always-human card whose words are the record, as its card labels Ask's wording of it. */
export interface WordingField<K extends string = string> {
  readonly name: K;
  /** What the record calls it: "The expert's answer", "Value". */
  readonly label: string;
  /** One line, or a few lines of words (the default). */
  readonly kind?: "line" | "words";
  /** D-422: its first line may be a short heading; the card says, as the person types, how it goes in (`headingSaid`). */
  readonly heading?: true;
}

/** The pages' own forms an always-human card draws in place of the generic fields. */
export const PERSON_FORMS = ["pursue", "trust", "gate"] as const;
export type PersonForm = (typeof PERSON_FORMS)[number];

/**
 * D-181: Reopen, debrief and outcome are the acts that work on a closed RFP, and each says so with
 * `closedOk`. So do making the go/no-go summary and sharing or withdrawing its link: a no pursue closes the RFP, and
 * the summary of that call is still worth reading (D-181). Confirming approvals from an RFP into the library does too: D-226 carries
 * them after a receipt is recorded and in the weekly sweep, when the RFP may be closed. Taking a receipt back does too (D-572):
 * the outcome stays.
 */
export const closedOkAllowed = (name: string) => name === "rfp_reopen" || name === "submission_receipt_take_back" || name === "submission_receipt_put_back" || name === "library_carry_confirm" || name === "go_no_go_make" || name === "go_no_go_link" || name === "go_no_go_unlink" || name.startsWith("debrief_") || name.startsWith("outcome_");

export function defineAction<S extends z.ZodType, R>(def: ActionDef<S, R>): ActionDef<S, R> {
  // The types already forbid what these checks refuse; they stay for a def built by spread, helper or cast.
  const { name } = def;
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`An action's name is lower case, digits and underscores: "${name}".`);
  if (def.closedOk && !closedOkAllowed(name)) throw new Error(`${name} cannot set closedOk: only reopen, debrief, outcome and the go/no-go summary work on a closed RFP (D-181).`);
  if (def.proposes && (def.class !== "show" || def.undo !== "none" || def.lasting || def.preview))
    throw new Error(`${name} cannot set proposes: only a show act with no reverse, no lasting consequence and no preview proposes words.`);
  if (def.back && (def.undo !== "none" || (def.class !== "do" && def.class !== "confirm")))
    throw new Error(`${name} cannot name a way back: only a do or confirm act Undo cannot reverse needs one (D-488).`);
  if (def.person || def.items) {
    if (def.class !== "confirm") throw new Error(`${name} cannot name person fields or items: only a confirm act has an always-human card (WO-ask step 3).`);
    const shape = def.input instanceof z.ZodObject ? (def.input.shape as Record<string, unknown>) : null;
    const missing = [...(def.person ?? []).map((f) => f.name), ...(def.items ? [def.items] : [])].filter((name) => !shape || !Object.hasOwn(shape, name));
    if (missing.length) throw new Error(`${name} names ${missing.join(", ")}, which its input does not have.`);
    for (const f of def.person ?? []) {
      if (f.when && (f.when.field === f.name || !def.person!.some((g) => g.name === f.when!.field && g.kind === "choice")))
        throw new Error(`${name}.${f.name} is asked when ${f.when.field} is picked, which is not another of its person fields' choices.`);
      if (f.options && f.kind !== "choice" && f.kind !== "picks") throw new Error(`${name}.${f.name} has options, so it is a choice or picks.`);
    }
  }
  if (def.wording) {
    if (def.class !== "confirm" || !def.person) throw new Error(`${name} cannot name wording: only a confirm act with person fields has an always-human card (WO-ask step 3, 2c).`);
    const shape = def.input instanceof z.ZodObject ? (def.input.shape as Record<string, unknown>) : null;
    const missing = def.wording.map((f) => f.name).filter((name) => !shape || !Object.hasOwn(shape, name));
    if (missing.length) throw new Error(`${name} names ${missing.join(", ")} as wording, which its input does not have.`);
    const both = def.wording.filter((f) => def.person!.some((g) => g.name === f.name));
    if (both.length) throw new Error(`${name}.${both[0].name} is wording and a person field: Ask may word the record, never the person's own field.`);
  }
  if (def.person?.some((f) => f.fromSource) && !def.wording) throw new Error(`${name} suggests a field from its wording's source, so it names wording.`);
  if (def.ownSource && !def.wording) throw new Error(`${name} holds its wording's source, so it names wording.`);
  if (def.messageOnly && (!def.wording || def.ownSource)) throw new Error(`${name} takes its wording from the person's message, so it names wording and holds no source of its own.`);
  if (def.form && (def.class !== "confirm" || !def.person)) throw new Error(`${name} cannot draw a page's form: only a confirm act with person fields has an always-human card.`);
  const hasRfpId = def.input instanceof z.ZodObject && Object.hasOwn(def.input.shape as Record<string, unknown>, "rfp_id");
  if (!def.rfp && hasRfpId) return Object.freeze({ ...def, rfp: (input: z.output<S>) => (input as { rfp_id: string }).rfp_id });
  return Object.freeze(def);
}

const contexts = new WeakMap<ActionDef, z.ZodType>();

/**
 * A confirm act's input without its person fields, what Ask's tool takes and a card is made from. The press
 * parses the whole input, the person's fields with it. Any other act's input is its own.
 */
export function contextInput(def: ActionDef): z.ZodType {
  if (!def.person?.length || !(def.input instanceof z.ZodObject)) return def.input;
  const made = contexts.get(def);
  if (made) return made;
  const schema = def.input.omit(Object.fromEntries(def.person.map((f) => [f.name, true])) as Record<string, true>);
  contexts.set(def, schema);
  return schema;
}

/** The pages an act refreshes when it has run: its own list, or the RFP's pages. */
export function refreshOf<S extends z.ZodType>(def: ActionDef<S, unknown>, input: z.output<S>): string[] {
  if (def.refresh) return def.refresh(input);
  const rfp_id = def.rfp?.(input);
  return rfp_id ? [`/rfps/${rfp_id}`] : [];
}

/** A default zod message gains the field it is about, so the caller knows what to fix. A definition's own message stands as written. */
const withField: z.core.$ZodErrorMap = (iss) => {
  const path = (iss.path ?? []).map(String).join(".");
  const fallback = z.config().localeError?.(iss);
  const message = typeof fallback === "string" ? fallback : fallback?.message;
  return path && message ? `${path}: ${message}` : undefined;
};

/**
 * The first steps of `runAction`, which a card also takes before it is made and again when it is
 * pressed: Ask may act at all, the input is parsed, `who` is checked, a closed RFP is refused
 * unless the definition says `closedOk`, and input only a button sends is refused to anyone else.
 */
export function checkAction<S extends z.ZodType>(def: ActionDef<S, unknown>, principal: Principal, raw: unknown, db: Db, schema: z.ZodType = def.input): { ok: true; input: z.output<S> } | ActionRefusal {
  // Ask's door is open only while Ask may act (`askActsOn`). Checked here as well as by the
  // press route, which presses a card as Ask (`via: "ask"`), so a card made while it could act runs nothing once the switch is off.
  if (principal.via === "ask" && !askActsOn()) return refusal("ask_acts_off");
  const parsed = schema.safeParse(raw, { error: withField });
  if (!parsed.success) return refusal("input_misfit", { says: parsed.error.issues[0]?.message });
  const input = parsed.data as z.output<S>;

  if (!mayRun(def.who, principal.role)) return refusal(def.who === "super_admin" ? "role_super_admin" : "role_writer");

  const rfp_id = def.rfp?.(input);
  // Before the act reads anything: the one RFP check every write shares (`rfpRefusal`).
  const refused = rfp_id ? rfpRefusal(db, rfp_id, principal.actor_id, { closedOk: def.closedOk }) : null;
  if (refused) return refused;
  const theirs = principal.via === "button" ? undefined : def.buttonOnly?.(input);
  if (theirs) return theirs;
  return { ok: true, input };
}

/** What an act's result may carry for a person at its button, and never for Ask or an outside agent: a token path, a link, a packet. */
export const TOKEN_KEYS = ["path", "links", "packets"] as const;

/**
 * An act run for anyone but a button returns its result without a token path, a link or a packet
 * (S2f H9), or a key its definition keeps for the button (`buttonResult`): those are the
 * button's, and whatever Ask or an outside agent is given can reach a model. The person reads the
 * link on its page. Only confirm acts return tokens today.
 */
function withoutTokens<R>(result: R, buttonResult: readonly string[] = []): R {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  const theirs = [...TOKEN_KEYS, ...buttonResult];
  return Object.fromEntries(Object.entries(result).filter(([key]) => !theirs.includes(key))) as R;
}

/**
 * Runs one action for a principal, in four steps: the input is parsed, `who` is checked, a closed
 * RFP is refused unless the definition says `closedOk`, then the act runs. Every refusal has the one
 * shape (`./refusal`). `ran` is told once the act has run, with the parsed input.
 *
 * With an `idempotency_key` (a tool call's turn and number), the same call replayed gets the first
 * call's result back and runs nothing (`./calls`); `keep` keeps what the caller made of the result
 * in the same row.
 *
 * The act runs charged to its person (D-182, `@/lib/domain/charge`): its model calls count against
 * their week, and the events it writes carry how it arrived. A background run it starts is the
 * system's unless that run says otherwise.
 */
export async function runAction<S extends z.ZodType, R>(
  def: ActionDef<S, R>,
  principal: Principal,
  raw: unknown,
  opts: { db?: Db; ran?: (input: z.output<S>) => void; idempotency_key?: string; gateway?: AiGateway; keep?: (result: R) => unknown; forPerson?: true } = {},
): Promise<R | ActionRefusal> {
  const db = opts.db ?? getDb();
  const go = async (): Promise<R | ActionRefusal> => {
    const checked = checkAction(def, principal, raw, db);
    if (!checked.ok) return checked;
    const ctx: ActionContext = { db, principal, ...(opts.gateway ? { gateway: opts.gateway } : {}), ...(opts.forPerson ? { forPerson: true as const } : {}) };
    const result = await chargeTo(chargeOf(principal), () => def.run(checked.input, ctx));
    opts.ran?.(checked.input);
    return seesLink(ctx) ? result : withoutTokens(result, def.buttonResult);
  };
  return opts.idempotency_key ? once(db, { key: opts.idempotency_key, action: def.name, principal }, go, opts.keep) : go();
}
