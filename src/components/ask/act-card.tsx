"use client";

import { Check, Copy, Download } from "lucide-react";
import { cardUndoLine } from "./card-undo-line";
import { usePathname } from "next/navigation";
import { useQueryState } from "nuqs";
import { useEffect, useId, useRef, useState } from "react";
import { CHECKBOX, FIELD_LABEL, HELP, LEGEND } from "@/components/tsi/human-act";
import { ChoiceList } from "@/components/tsi/choice-list";
import { Card } from "@/components/tsi/card";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { TextLink } from "@/components/tsi/text-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LinkBox } from "@/components/write/link-box";
import type { CardPersonField, CardView } from "@/lib/actions/cards";
import { cn } from "@/lib/utils";
import { SignetMark } from "@/components/brand/signet-mark";
import { keepAsk } from "./answer";
import { CardForm } from "./card-forms";
import { headingLines } from "@/lib/write/added-words";
import { CardWording, wordingEdits } from "./card-wording";
import { FORM_CODES, type Pressed, type PressedLink, type PressedLinks } from "./use-ask";

/**
 * The do-card (D-181's press rule; DESIGN, "A card is the always-human act"): an act Ask may not run waits here for
 * the person. Never the confirm form: nothing preselected, no shortcut presses it. Every press goes through the one
 * endpoint, which checks the card and person again before anything runs.
 *
 * A confirm act's card is the always-human form (D-181 rule 12): fields empty until the person fills them, records all
 * checked. Ask never fills them. A press refused for input is a form error and the button stays; one refused for how
 * things stand takes the button away. Until the turn is saved, the card shows Ask's sentence and no buttons.
 */

export function ActCard({
  says,
  card,
  read,
  readFrom,
  idle,
  press,
}: {
  says: string;
  card: CardView | undefined;
  read: ReadonlyArray<{ href: string; page: string }>;
  readFrom: string | null;
  /** No turn is running, so a press can't cross one. */
  idle: boolean;
  press: (card_id: string, decision: "accepted" | "rejected" | "fresh", edits?: Record<string, unknown>) => Promise<Pressed>;
}) {
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  /** Empty to start, never filled by Ask. */
  const [values, setValues] = useState<PersonValues>({});
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [worded, setWorded] = useState<Readonly<Record<string, string>>>({});
  const fieldIds = useId();
  const emptyRequired = fieldsFor(card?.person ?? [], values).filter((f) => f.required && pressValue(f, values[f.name]) === undefined).map((f) => f.name);
  /** A refusal about input no longer stands once the person starts fixing it. */
  const edit = (change: () => void) => {
    setFailed(null);
    change();
  };
  /** Shown once to the card's maker. */
  const [link, setLink] = useState<PressedLink | null>(null);
  const [links, setLinks] = useState<PressedLinks>([]);
  /** D-398. */
  const [download, setDownload] = useState<{ path: string; name: string } | null>(null);
  const [copy, setCopy] = useState<string | null>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  const act = useRef<HTMLButtonElement>(null);
  const shown = useRef(card?.id);

  const waiting = !card || card.decision === "pending";
  const stale = waiting ? (card?.stale ?? null) : null;
  const held = waiting ? (card?.held ?? stopped) : null;
  const none = !!card?.items && unchecked.size >= card.items.list.length;

  useEffect(() => {
    if (!card || shown.current === card.id) return;
    const replaced = !!shown.current;
    shown.current = card.id;
    setStopped(null);
    setFailed(null);
    setSent(false);
    setValues({});
    setUnchecked(new Set());
    setWorded({});
    if (replaced) act.current?.focus({ preventScroll: true });
  }, [card]);

  useEffect(() => {
    if (!sent || waiting) return;
    outcome.current?.focus({ preventScroll: true });
    // D-228: the seal marks the person's press, never anything Signet did; under reduced motion nothing moves.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    outcome.current
      ?.closest<HTMLElement>("[data-act-card]")
      ?.animate?.([{ transform: "scale(1)" }, { transform: "scale(0.97)", offset: 0.4 }, { transform: "scale(1)" }], { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }, [sent, waiting]);
  useEffect(() => {
    if (stopped) outcome.current?.focus({ preventScroll: true });
  }, [stopped]);

  const go = async (decision: "accepted" | "rejected" | "fresh") => {
    if (!card || busy) return;
    if (decision === "accepted" && none) {
      setFailed(NONE_CHECKED);
      return;
    }
    // The button never greys out.
    const unpicked = decision === "accepted" && !card.form ? fieldsFor(card.person ?? [], values).find((f) => f.required && f.kind === "choice" && !values[f.name]) : undefined;
    if (unpicked) {
      setFailed(choosePrompt(unpicked.label));
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      const r = await press(card.id, decision, decision === "accepted" ? editsOf(card, values, unchecked, worded) : undefined);
      if (r.ok) {
        setSent(true);
        if (r.link) setLink(r.link);
        if (r.links) setLinks(r.links);
        if (r.download) setDownload(r.download);
        if (r.copy !== undefined) setCopy(r.copy);
      }
      else if (!r.code || FORM_CODES.has(r.code)) {
        setFailed(r.message);
        // D-435.
        const first = emptyRequired[0];
        if (first) requestAnimationFrame(() => document.getElementById(`${fieldIds}-${first}`)?.focus());
      }
      else setStopped(r.message);
    } finally {
      setBusy(false);
    }
  };

  /** A page form's submit as this card's press: fixable refusals show under its button; others stop the card. */
  const pressForm = async (edits: Record<string, unknown>): Promise<{ ok: boolean; message: string }> => {
    if (!card) return { ok: false, message: "" };
    setFailed(null);
    const r = await press(card.id, "accepted", edits);
    if (r.ok) {
      setSent(true);
      return { ok: true, message: r.message };
    }
    if (r.code && !FORM_CODES.has(r.code)) setStopped(r.message);
    return { ok: false, message: r.message };
  };

  const dismiss = card?.dismiss && (
    <Button size="sm" variant="ghost" disabled={busy || !idle} onClick={() => void go("rejected")}>
      Dismiss
    </Button>
  );

  return (
    // D-206.
    <Card
      title={card?.lands_on ? place(card.lands_on) : waiting ? "Waiting for you" : "Decided"}
      heading="h3"
      oneRow
      actions={card?.lands_on && <GoToIt to={card.lands_on} />}
      // Named by the change too, so two cards waiting at once read apart.
      attrs={{ "aria-label": `${waiting ? "A change waiting for you" : "A change you decided"}: ${card?.says ?? says}`, "data-act-card": "" }}
      className={cn(waiting && "border-dashed border-border-strong")}
      bodyClassName="flex flex-col gap-2 px-4 py-3"
    >
      {read.length > 0 && <ReadLine read={read} />}
      <p className="text-body text-pretty">{card?.says ?? says}</p>
      {card?.source && <p className="text-meta text-pretty text-tertiary">Some of its words come from {card.source}.</p>}
      {waiting && card && cardUndoLine(card) && <p className="text-table text-pretty text-muted-foreground">{cardUndoLine(card)}</p>}
      {waiting && readFrom && <p className="text-meta text-pretty text-tertiary">This conversation read {readFrom}.</p>}

      {waiting && card && !sent && (
        <>
          {stale || held ? (
            <p ref={outcome} tabIndex={-1} className="text-table text-pretty text-muted-foreground outline-none">
              {stale ?? held}
            </p>
          ) : (
            <>
              {card.wording && card.quotes && (
                <CardWording quotes={card.quotes} wording={card.wording} values={worded} disabled={busy} set={(name, v) => edit(() => setWorded((was) => ({ ...was, [name]: v })))} />
              )}
              {card.items && <ItemList items={card.items} unchecked={unchecked} disabled={busy} toggle={(id) => edit(() => setUnchecked((u) => toggled(u, id)))} />}
              {card.form ? (
                <CardForm form={card.form} person={card.person ?? []} recordsAs={card.records_as} disabled={!idle} press={(edits) => pressForm(edits)} />
              ) : (
                <>
                  {fieldsFor(card.person ?? [], values).map((f) => (
                    <PersonField
                      key={f.name}
                      field={f}
                      value={values[f.name]}
                      disabled={busy}
                      set={(v) => edit(() => setValues((was) => ({ ...was, [f.name]: v })))}
                      inputId={`${fieldIds}-${f.name}`}
                      invalid={!!failed && emptyRequired.includes(f.name)}
                      errorId={`${fieldIds}-error`}
                    />
                  ))}
                  {/* D-435: a press the person's fields refused says so under them, where the fix is. */}
                  {failed && errorUnderFields(card, stale, held) && <FormError id={`${fieldIds}-error`}>{failed}</FormError>}
                  {(() => {
                    // D-422.
                    const told = [...card.told, ...headingLines(card.wording, worded)];
                    return told.length ? <p className="text-table text-pretty text-muted-foreground">{told.join(" ")}</p> : null;
                  })()}
                  <p className="text-meta text-pretty text-muted-foreground">Records as {card.records_as}</p>
                </>
              )}
            </>
          )}
          {stale ? (
            (card.fresh || card.dismiss) && (
              <div className="flex flex-wrap gap-1.5">
                {card.fresh && (
                  <Button size="sm" variant="secondary" disabled={busy || !idle} data-pending={busy || undefined} onClick={() => void go("fresh")}>
                    Make a fresh card
                  </Button>
                )}
                {dismiss}
              </div>
            )
          ) : held ? (
            dismiss && <div className="flex flex-wrap gap-1.5">{dismiss}</div>
          ) : card.form ? (
            dismiss && <div className="flex flex-wrap gap-1.5">{dismiss}</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              <Button ref={act} size="sm" disabled={busy || !idle} data-pending={busy || undefined} onClick={() => void go("accepted")} className="h-auto min-h-7 max-w-full py-1 text-left whitespace-normal">
                {card.title}
              </Button>
              {dismiss}
            </div>
          )}
          {/* The exact opposite of the line under the fields, so a refused press always shows its words once. */}
          {failed && !errorUnderFields(card, stale, held) && <FormError>{failed}</FormError>}
        </>
      )}

      {!waiting && card?.decided && (
        <p ref={outcome} tabIndex={-1} className="flex items-start gap-1.5 text-table text-pretty text-muted-foreground outline-none">
          {/* A press made here wears the person's seal, which rings once; a card decided elsewhere keeps the plain check. */}
          {card.decided.ran && (sent ? <Seal /> : <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />)}
          {card.decided.line}
        </p>
      )}
      {link && <LinkBox path={link.path} expiresAt={link.expires_at} emailedTo={link.emailed_to} />}
      {links.length > 0 && <LinkList links={links} />}
      {download && /^\/rfps\/[^/]+\/requirements\/gates-export\?/.test(download.path) && <DownloadRow file={download} />}
      {copy !== null && <CopyText text={copy} />}
    </Card>
  );
}

/** The button stays live (only a press in flight locks it) and says why it can't run. */
const NONE_CHECKED = "Every one is unchecked. Check at least one, or dismiss the card.";

const toggled = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
};

/** Filled fields, changed wordings and kept (or unchecked) records. Nothing for an act card. */
function editsOf(card: CardView, values: PersonValues, unchecked: ReadonlySet<string>, worded: Readonly<Record<string, string>>): Record<string, unknown> | undefined {
  if (!card.person && !card.items) return undefined;
  const edits: Record<string, unknown> = { ...wordingEdits(card.wording, worded) };
  // Not sent if the card doesn't ask for it now, whatever the person typed before changing their pick.
  for (const f of fieldsFor(card.person ?? [], values)) {
    const v = pressValue(f, values[f.name]);
    if (v !== undefined) edits[f.name] = v;
  }
  if (card.items) {
    const left = card.items.list.filter((i) => unchecked.has(i.id)).map((i) => i.id);
    if (card.items.leave_out) edits[card.items.name] = left;
    else if (left.length) edits[card.items.name] = card.items.list.filter((i) => !unchecked.has(i.id)).map((i) => i.id);
  }
  return edits;
}

type PersonValue = string | boolean | readonly string[];
type PersonValues = Readonly<Record<string, PersonValue>>;

/** Nothing when the person left it empty. */
function pressValue(f: CardPersonField, v: PersonValue | undefined): unknown {
  switch (f.kind) {
    case "choice":
      return typeof v === "string" && v ? v : undefined;
    case "picks":
      return Array.isArray(v) && v.length ? [...v] : undefined;
    case "check":
      return v === true ? true : undefined;
    case "number": {
      const n = typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
      return Number.isFinite(n) ? n : undefined;
    }
    case "lines": {
      const lines = typeof v === "string" ? v.split("\n").map((l) => l.trim()).filter(Boolean) : [];
      return lines.length ? lines : undefined;
    }
    default:
      return typeof v === "string" && v.trim() ? v.trim() : undefined;
  }
}

/** As the press works it out (`askedNow`, lib/actions/cards.ts). */
export function askedOn(field: CardPersonField, values: PersonValues, person: readonly CardPersonField[]): boolean {
  if (!field.when) return true;
  const picked = values[field.when.field];
  if (typeof picked !== "string" || !picked) return false;
  if (field.when.is) return field.when.is.includes(picked);
  const choice = person.find((f) => f.name === field.when!.field);
  return !!field.when.differs && !!choice?.suggested && picked !== choice.suggested && !choice.agrees.includes(picked);
}

/** The only fields a press sends. */
export const choosePrompt = (label: string) =>
  /^(where|what|who|why|how|which|when)\b/i.test(label) ? `Choose ${label.charAt(0).toLowerCase()}${label.slice(1)}.` : `Choose one for “${label}”.`;

/** D-435: both lines read this one answer, so exactly one of them shows. */
export const errorUnderFields = (card: Pick<CardView, "form" | "person">, stale: string | null, held: string | null): boolean =>
  !stale && !held && !card.form && (card.person?.length ?? 0) > 0;

export const fieldsFor = (person: readonly CardPersonField[], values: PersonValues) => person.filter((f) => askedOn(f, values, person));

function LinkList({ links }: { links: PressedLinks }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-table text-pretty">Copy each link and send it yourself. They are shown once.</p>
      <ul className="flex flex-col gap-1.5">
        {links.map((l) => (
          <li key={l.path} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-table" title={l.label ?? undefined}>
              {l.label ?? "A review link"}
            </span>
            <CopyLink path={l.path} label={l.label} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** D-398: the file's own route checks the person and records it. */
function DownloadRow({ file }: { file: { path: string; name: string } }) {
  return (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 text-table text-pretty break-words">
        {file.name}
      </span>
      <a href={file.path} download className={buttonVariants({ size: "sm", variant: "outline" })}>
        <Download aria-hidden />
        Download
      </a>
    </div>
  );
}

/** D-398. */
function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col items-start gap-1.5">
      <pre className="max-h-48 w-full overflow-auto border-l-2 border-border pl-3 font-sans text-table whitespace-pre-wrap">{text}</pre>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        <Copy aria-hidden />
        {copied ? "Copied" : "Copy text"}
      </Button>
    </div>
  );
}

function CopyLink({ path, label }: { path: string; label: string | null }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={label ? `Copy the link for ${label}` : "Copy the link"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(`${window.location.origin}${path}`);
          setCopied(true);
        } catch {
          setCopied(false);
        }
      }}
    >
      <Copy aria-hidden />
      {copied ? "Copied" : "Copy link"}
    </Button>
  );
}

const RADIOS_MAX = 6;

/** Empty always: the app's suggestion is marked beside its option or under the field, never filled in. */
function PersonField({ field, value, disabled, set, invalid = false, errorId, inputId }: { field: CardPersonField; value: PersonValue | undefined; disabled: boolean; set: (value: PersonValue) => void; invalid?: boolean; errorId?: string; inputId?: string }) {
  const made = useId();
  const id = inputId ?? made;
  // D-435.
  const marked = invalid ? { "aria-invalid": true as const, ...(errorId ? { "aria-describedby": errorId } : {}) } : {};
  const optional = !field.required && <span className="text-muted-foreground"> (optional)</span>;
  if (field.kind === "choice" && field.options.length <= RADIOS_MAX) {
    return (
      <fieldset className="min-w-0">
        <legend id={`${id}-legend`} className={LEGEND}>
          {field.label}
          {optional}
        </legend>
        <ChoiceList
          labelledBy={`${id}-legend`}
          disabled={disabled}
          value={typeof value === "string" ? value : null}
          onValueChange={set}
          choices={field.options.map((o) => ({ value: o.value, label: o.label, hint: o.hint, trailing: o.value === field.suggested ? <SuggestedTag /> : undefined }))}
        />
      </fieldset>
    );
  }
  if (field.kind === "choice") {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className={FIELD_LABEL}>
          {field.label}
          {optional}
        </label>
        <ChoiceSelect
          id={id}
          value={typeof value === "string" ? value : ""}
          onValueChange={set}
          placeholder="Choose one"
          options={field.options.map((o) => ({ value: o.value, label: o.value === field.suggested ? `${o.label} (suggested)` : o.label }))}
          className="max-w-sm"
          {...marked}
        />
      </div>
    );
  }
  if (field.kind === "picks") {
    const picked = Array.isArray(value) ? value : [];
    return (
      <fieldset className="min-w-0">
        <legend className={LEGEND}>
          {field.label}
          {optional}
        </legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {field.options.map((o) => (
            <label key={o.value} className="flex items-center gap-1.5 text-table">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={picked.includes(o.value)}
                disabled={disabled}
                onChange={() => set(picked.includes(o.value) ? picked.filter((p) => p !== o.value) : [...picked, o.value])}
              />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (field.kind === "check") {
    return (
      <label className="flex items-start gap-2 text-table">
        <input type="checkbox" className={cn(CHECKBOX, "mt-0.5")} checked={value === true} disabled={disabled} onChange={(e) => set(e.currentTarget.checked)} />
        <span className="min-w-0 text-pretty">
          {field.label}
          {optional}
        </span>
      </label>
    );
  }
  const text = typeof value === "string" ? value : "";
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {field.label}
        {optional}
      </label>
      {field.reasons.length > 0 && (
        <div role="group" aria-label={`Choose a reason for ${field.label.toLowerCase()}`} className="flex flex-wrap gap-1">
          {field.reasons.map((r) => (
            <Button key={r} type="button" size="sm" variant="outline" disabled={disabled} aria-pressed={text === r} onClick={() => set(r)} className="h-auto min-h-7 py-1 text-left whitespace-normal">
              {r}
            </Button>
          ))}
        </div>
      )}
      {field.kind === "line" ? (
        <Input id={id} value={text} disabled={disabled} onChange={(e) => set(e.currentTarget.value)} {...marked} />
      ) : field.kind === "number" ? (
        <Input id={id} type="number" inputMode="decimal" min={0} step="any" value={text} disabled={disabled} onChange={(e) => set(e.currentTarget.value)} className="max-w-32" />
      ) : (
        <>
          <Textarea id={id} rows={field.kind === "lines" ? 3 : 2} value={text} disabled={disabled} onChange={(e) => set(e.currentTarget.value)} {...marked} />
          {field.kind === "lines" && <p className={HELP}>One per line.</p>}
        </>
      )}
      {field.suggested && (
        <p className={cn(HELP, "flex min-w-0 flex-wrap items-center gap-1.5")}>
          <SuggestedTag />
          <span className="min-w-0 text-pretty break-words">{field.suggested}</span>
        </p>
      )}
    </div>
  );
}

function ItemList({ items, unchecked, disabled, toggle }: { items: NonNullable<CardView["items"]>; unchecked: ReadonlySet<string>; disabled: boolean; toggle: (id: string) => void }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className={cn(FIELD_LABEL, "mb-1")}>{items.leave_out ? "Uncheck any to leave it out" : "Uncheck any to leave it off"}</legend>
      <ul className="-mx-1 flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto px-1 py-0.5">
        {items.list.map((i) => (
          <li key={i.id} className="min-w-0">
            <label className="flex items-start gap-2 text-table">
              <input type="checkbox" className={cn(CHECKBOX, "mt-0.5")} checked={!unchecked.has(i.id)} disabled={disabled} onChange={() => toggle(i.id)} />
              <span className="min-w-0 text-pretty break-words">{i.label}</span>
            </label>
          </li>
        ))}
      </ul>
      {unchecked.size > 0 && <p className={HELP}>{`${items.list.length - unchecked.size} of ${items.list.length} checked.`}</p>}
    </fieldset>
  );
}


/** A link, so it moves the page only when pressed. */
const place = (to: NonNullable<CardView["lands_on"]>) => (to.rfp ? `${to.rfp} · ${to.page}` : to.page);

function GoToIt({ to }: { to: NonNullable<CardView["lands_on"]> }) {
  const [ask] = useQueryState("ask");
  if (usePathname() === to.href) return null;
  return <TextLink href={keepAsk(to.href, ask)}>Go to it</TextLink>;
}

/** Each a link by its title, never a path. */
function ReadLine({ read }: { read: ReadonlyArray<{ href: string; page: string }> }) {
  const [ask] = useQueryState("ask");
  return (
    <p className="text-meta text-pretty text-tertiary">
      It read{" "}
      {read.map((r, i) => (
        <span key={r.href}>
          {i > 0 && (i === read.length - 1 ? " and " : ", ")}
          <TextLink inline href={keepAsk(r.href, ask)}>
            {r.page}
          </TextLink>
        </span>
      ))}
      .
    </p>
  );
}

/** D-228. */
function Seal() {
  return (
    <span aria-hidden data-seal className="mt-px grid size-4.5 shrink-0 place-items-center rounded-full bg-surface-selected motion-safe:animate-seal">
      <SignetMark className="size-2.5" />
    </span>
  );
}
