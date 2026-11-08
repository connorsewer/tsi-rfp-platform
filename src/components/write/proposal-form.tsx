"use client";

import { useRouter } from "next/navigation";
import { useCanWrite } from "@/components/shell/who-can";
import { MatrixSwitchLine } from "@/components/matrix/matrix-switch-line";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Section } from "@/components/decide/section";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { RfpAsks, type RfpAsksActs, type RfpAsksView } from "@/components/write/rfp-asks";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Segmented } from "@/components/tsi/sub-nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Optional } from "@/components/tsi/form-field";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { EVERY_DRAFTED, notDrafted } from "@/lib/write/not-drafted";
import { changedSince, nothingChanged, type ChangedChoices } from "@/lib/export/proposal/changed";
import { SuggestedTag } from "@/components/tsi/suggested-tag";

/**
 * D-177. Draft › Proposal: the whole package in Nikki's branded template. What the app knows is
 * already filled; a person adds what only they can say, and the rail lists what the document
 * would still show as [brackets]. Download saves first, so the file is always what is on screen.
 * D-265: a change saves on its own a moment after typing stops, and leaving the page saves first.
 */

/** How long after the last change the page saves on its own. */
const AUTOSAVE_MS = 1500;

type Fields = Record<string, string>;

export interface ProposalFormSettings {
  template: string;
  cover: string;
  lockup: string;
  answers: string;
  fields: Fields;
  /** D-265. Only once a person said it. */
  summary?: { on: boolean; pages: number | null };
}

export interface ProposalFormProps {
  rfpId: string;
  /** D-269. What the RFP asks the letter and the summary to say; acts only for someone who can write. */
  asks?: { letter?: RfpAsksView | null; summary?: RfpAsksView | null; acts?: RfpAsksActs };
  settings: ProposalFormSettings;
  templates: Array<{ id: string; label: string; brand: string; lockups: boolean; closingHeadline: boolean; signers: Array<{ name: string; title: string; note?: string }> }>;
  lockups: Array<{ id: string; label: string }>;
  unfilled: Array<{ field: string | null; label: string }>;
  counts: { questions: number; answered: number; appendices: number };
  /** D-332: whether this file carries the compliance matrix, and after which heading; its switch is on Draft › Compliance matrix. */
  matrix: { on: boolean; after: string | null; empty: boolean };
  /** Takes only what the page changed; the save keeps the rest. */
  save: (choices: ChangedChoices) => Promise<{ ok: boolean; message: string }>;
  /** The file is a writer's or a super admin's to take (`takesWord`); anyone else reads the page. */
  canDownload?: boolean;
  /** The client's short name from the RFP's details: what the proposal says after the first mention. */
  clientShort?: string | null;
  /** D-415. Saves the short name on the RFP; a writer sets it here. Missing for someone who only reads the page. */
  saveShort?: (value: string) => Promise<{ ok: boolean; message: string }>;
  /** D-241. The RFP's executive summary question the summary comes from, when it has one. */
  summaryFrom?: { requirement_id: string; label: string | null; page_limit: number | null } | null;
  /** D-265. The summary's page limit as Signet read it from the RFP, for a person to confirm. */
  summaryRead?: { pages: number; requirement_id: string; label: string | null } | null;
  /** D-265. Who said whether the proposal has a summary. */
  summarySaidBy?: string | null;
  /** D-265. Who wrote the summary page's words, and whether Signet can draft them from the answers now. */
  summaryDraft?: SummaryDraftView | null;
  /** D-265. Drafts the summary page from the answers, charged to the person; absent for someone who can't. */
  redraft?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  /** D-265. Keeps Signet's draft as the person's own words; absent for someone who can't. */
  confirmWords?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  /** D-414. Who wrote the letter's body, and whether Signet can draft it from the answers now. */
  letterDraft?: SummaryDraftView | null;
  /** D-414. The RFP's own cover letter question, when it asks for one: that answer is the cover letter. */
  letterFrom?: { requirement_id: string; label: string | null } | null;
  /** D-414. Drafts the letter from the answers, charged to the person; absent for someone who can't. */
  redraftLetter?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  /** D-414. Keeps Signet's letter as the person's own words; absent for someone who can't. */
  confirmLetter?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  /** D-414. The person's own name, for "Records as" under Confirm words: a person confirms, never Signet. */
  myName?: string | null;
  /** D-414. Whether the RFP is closed: an edited Word copy is uploaded only while it is open. */
  closed?: boolean;
  /** D-241. What the template's "RFP No." reads for this RFP's type: "RFQ", "ITB", "Solicitation". */
  rfxWord?: string;
  /** People, so picking a contact's name fills their title, email and phone. */
  people?: Array<{ name: string; title: string | null; email: string | null; phone: string | null }>;
}

export interface SummaryDraftView {
  /** Who last wrote the lead or summary: Signet's draft, a person, or nobody yet. */
  writer: "signet" | "person" | null;
  /** When Signet drafted it, and from how many answers. */
  at: string | null;
  answers: number;
  /** Why Signet can't draft it now; null when it can. */
  why: string | null;
  running: boolean;
  /** How the last Redraft ended. */
  last: { ok: boolean; message: string } | null;
}

/**
 * D-265, D-414. Signet's draft of a part of the proposal: Draft or Redraft from the answers, charged
 * to the person, and Confirm words, which a person presses to keep Signet's words as theirs. Shown
 * only while the words are still Signet's (or nobody's).
 */
function SignetDraft({ view, what, rfpId, redraft, confirm, myName, signets, untouched, dirty, persist }: { view: SummaryDraftView; what: string; rfpId: string; redraft: (rfp_id: string) => Promise<{ ok: boolean; message: string }>; confirm?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>; myName?: string | null; signets: boolean; untouched: boolean; dirty: boolean; persist: () => Promise<boolean> }) {
  const router = useRouter();
  const [drafting, startDrafting] = useTransition();
  const [confirming, startConfirming] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Pressed while it could not run: its reason then shows as the error, and only while it holds.
  const [whyPressed, setWhyPressed] = useState(false);
  // While Signet drafts, the page looks again every few seconds; a change still to save keeps its words.
  useEffect(() => {
    if (!view.running) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [view.running, router]);
  // Once a person has changed the words, here or saved, Signet leaves them: no Redraft over them.
  if (view.writer === "person" || !(untouched || view.running)) return null;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          pending={drafting || view.running}
          onClick={() => {
            // Acts are never disabled: while drafting cannot run yet, the press says why beside the button.
            if (view.running) return;
            if (view.why) return setWhyPressed(true);
            startDrafting(async () => {
              // Other fields changed on the page are saved first, as Continue to Export does.
              if (dirty && !(await persist())) return;
              const r = await redraft(rfpId);
              setError(r.ok ? null : r.message);
              if (r.ok) router.refresh();
            });
          }}
        >
          {view.running ? "Drafting…" : view.writer === "signet" ? "Redraft from the answers" : "Draft from the answers"}
        </Button>
        {/* The person's other choice about Signet's draft: keep its words as theirs. */}
        {confirm && signets && !view.running && (
          <span className="flex flex-col gap-0.5 pt-1">
            <button
              type="button"
              className={LINK_ALONE}
              disabled={confirming}
              onClick={() =>
                startConfirming(async () => {
                  // Rule 7: never disabled. Other fields changed on the page are saved first, then the words confirmed.
                  if (dirty && !(await persist())) return;
                  const r = await confirm(rfpId);
                  setError(r.ok ? null : r.message);
                  if (r.ok) router.refresh();
                })
              }
            >
              Confirm words
            </button>
            {myName && <span className="text-meta text-muted-foreground">Records as {myName}</span>}
          </span>
        )}
      </div>
      {/* W-22: why it cannot run shows only after a press, as the error beside the button. */}
      {!(whyPressed && view.why) && (
        <p className="text-meta text-pretty text-muted-foreground">
          {view.running ? `Signet is drafting ${what} from the answers. It shows above when it is done.` : view.writer === "signet" ? "Charged to you. It replaces Signet's draft." : "Charged to you."}
        </p>
      )}
      {whyPressed && view.why && !view.running ? <FormError>{view.why}</FormError> : (error ?? (view.last && !view.last.ok ? view.last.message : null)) && <FormError>{error ?? view.last!.message}</FormError>}
    </div>
  );
}

// "summary" would share the Executive summary card's id, so its box takes its own.
const FIELD_ID = (k: string) => (k === "summary" ? "proposal-summary-box" : `proposal-${k.replace(/_/g, "-")}`);

function Text({ k, label, hint, placeholder, preview, fields, set, missing, area, rows, list, optional, suggested }: { optional?: boolean; suggested?: boolean; k: string; label: string; hint?: React.ReactNode; /** D-372. An example of what goes here, shown while the field is empty. */ placeholder?: string; preview?: string; fields: Fields; set: (k: string, v: string) => void; missing: Set<string>; area?: boolean; rows?: number; list?: string }) {
  const hintId = useId();
  const common = {
    id: FIELD_ID(k),
    value: fields[k] ?? "",
    placeholder,
    "aria-describedby": hint ? hintId : undefined,
    "data-missing": missing.has(k) || undefined,
    // Rule 13: a dashed edge is a suggestion; an empty field keeps its solid border.
    // D-394 (W-36): a field Still to fill is not an error (states.md): it keeps the plain surface and its solid border,
    // and the side card's Still to fill list says it is blank. Red is kept for a save that fails, said in words with
    // FormError. The example is one step lighter than the hints and typed words (text-tertiary keeps 6:1 on white,
    // 7.6:1 dark), so it never reads as filled.
    className: cn(
      area && "min-h-16",
      suggested && "border-dashed",
      "placeholder:text-tertiary",
    ),
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={common.id} className="text-table">
        {label}
        {optional && <> <Optional /></>}
        {suggested && <> <SuggestedTag /></>}
      </label>
      {area ? <Textarea {...common} rows={rows} onChange={(e) => set(k, e.target.value)} /> : <Input {...common} list={list} autoComplete={list ? "off" : undefined} onChange={(e) => set(k, e.target.value)} />}
      {hint && (
        <p id={hintId} className="text-meta text-pretty text-muted-foreground">
          {hint}
        </p>
      )}
      {preview && (
        <p className="text-meta text-pretty" aria-live="polite">
          <span className="text-muted-foreground">Reads: </span>
          {preview}
        </p>
      )}
    </div>
  );
}

/**
 * D-265. Leaving with a change not saved yet saves it first: an in-app link waits for the save, then
 * goes; a reload or closing the tab asks, since the browser can't wait.
 */
function useSaveBeforeLeaving(dirty: boolean, flush: () => Promise<boolean>, go: (href: string) => void) {
  const latest = useRef({ flush, go });
  useEffect(() => {
    latest.current = { flush, go };
  });
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture on the document runs before Next's Link handler.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || to.pathname === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      void latest.current.flush().then((ok) => ok && latest.current.go(to.pathname + to.search + to.hash));
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}

/** D-265. The summary's page limit: Signet's reading from the RFP is a suggestion until a person confirms it. */
function SummaryLimit({
  pages,
  set,
  said,
  saidBy,
  read,
  rfpId,
  confirm,
}: {
  pages: number | null;
  set: (pages: number | null) => void;
  said: boolean;
  saidBy?: string | null;
  read?: { pages: number; requirement_id: string; label: string | null } | null;
  rfpId: string;
  confirm: () => void;
}) {
  const id = useId();
  const hintId = useId();
  const suggested = !said && !!read;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-table">
        Page limit <Optional />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          max={50}
          // Rule 13: a dashed edge is a suggestion.
          className={cn("w-20 tabular-nums", suggested && "border-dashed")}
          value={pages ?? ""}
          aria-describedby={hintId}
          onChange={(e) => {
            const n = Number.parseInt(e.target.value, 10);
            set(Number.isFinite(n) && n >= 1 ? Math.min(n, 50) : null);
          }}
        />
        <span className="text-table text-muted-foreground">{pages === 1 ? "page" : "pages"}</span>
        {suggested && <SuggestedTag />}
      </div>
      <p id={hintId} className="text-meta text-pretty text-muted-foreground">
        {read ? (
          <>
            Signet read a {read.pages.toLocaleString()}-page limit from <TextLink inline href={`/rfps/${rfpId}/requirements?req=${encodeURIComponent(read.requirement_id)}`}>{read.label ? `§${read.label}` : "the RFP"}</TextLink>.{" "}
          </>
        ) : (
          "Signet found no page limit for the summary in the RFP. "
        )}
        Blank for no limit.{" "}
        {said ? (
          saidBy ? `Confirmed by ${saidBy}.` : "Confirmed."
        ) : (
          <button type="button" onClick={confirm} className={LINK_ALONE}>
            Confirm {pages ? `${pages.toLocaleString()} ${pages === 1 ? "page" : "pages"}` : "no limit"}
          </button>
        )}
      </p>
    </div>
  );
}

export function ProposalForm({ rfpId, settings, templates, lockups, unfilled, counts, matrix, save, canDownload = false, clientShort, saveShort, summaryFrom, summaryRead, summarySaidBy, summaryDraft, redraft, confirmWords, letterDraft, letterFrom, redraftLetter, confirmLetter, myName, closed = false, rfxWord = "RFP", people = [], asks }: ProposalFormProps) {
  const router = useRouter();
  const canWrite = useCanWrite();
  const [s, setS] = useState(settings);
  // D-265: until a person says it, the proposal has a summary with the limit Signet read; saving the page doesn't say it for them.
  const summary = s.summary ?? { on: true, pages: summaryRead?.pages ?? null };
  const [dirty, setDirty] = useState(false);
  const edits = useRef(0);
  // What the page last loaded or saved: a save sends only what differs from it.
  const [base, setBase] = useState(settings);
  // Fresh settings after a save (or anyone's, on refresh) show here unless a change is still to save.
  const [loaded, setLoaded] = useState(settings);
  if (settings !== loaded) {
    setLoaded(settings);
    if (!dirty) {
      setS(settings);
      setBase(settings);
    }
  }
  // D-415: the short name is the RFP's, not the proposal's, so it keeps its own last-saved value; the page's Save sends it too.
  const [shortName, setShortName] = useState(clientShort ?? "");
  const [baseShort, setBaseShort] = useState(clientShort ?? "");
  const [loadedShort, setLoadedShort] = useState(clientShort ?? "");
  if ((clientShort ?? "") !== loadedShort) {
    setLoadedShort(clientShort ?? "");
    if (!dirty) {
      setShortName(clientShort ?? "");
      setBaseShort(clientShort ?? "");
    }
  }
  const [message, setMessage] = useState<{ ok: boolean; message: string } | null>(null);
  // D-265: Signet's draft reads as a suggestion until someone changes its words or confirms them.
  const untouched = s.fields.lead === base.fields.lead && s.fields.summary === base.fields.summary;
  const signets = summaryDraft?.writer === "signet" && untouched;
  // D-414: the same for the letter's body.
  const letterUntouched = s.fields.letter_body === base.fields.letter_body;
  const letterSignets = !letterFrom && letterDraft?.writer === "signet" && letterUntouched;
  const [saving, startSave] = useTransition();
  const [continuing, startContinue] = useTransition();
  const ids = { template: useId(), signer: useId() };
  const tpl = templates.find((t) => t.id === s.template) ?? templates[0];
  const missing = new Set(dirty ? [] : unfilled.map((u) => u.field).filter((f): f is string => !!f));

  const change = (next: ProposalFormSettings) => {
    edits.current += 1;
    setS(next);
    setDirty(true);
    setMessage(null);
  };
  const setSummary = (next: Partial<{ on: boolean; pages: number | null }>) => change({ ...s, summary: { ...summary, ...next } });
  const set = (k: string, v: string) => change({ ...s, fields: { ...s.fields, [k]: v } });
  const field = { fields: s.fields, set, missing };
  const shortField = {
    fields: { client_short: shortName },
    set: (_k: string, v: string) => {
      edits.current += 1;
      setShortName(v);
      setDirty(true);
      setMessage(null);
    },
    missing: new Set<string>(),
  };
  const peopleList = useId();
  // A name that is someone in People brings their title, email and phone with it, into each field
  // that is empty or still shows the person named before; what someone typed there stays.
  const person = (name: string | undefined) => people.find((x) => x.name.trim().toLowerCase() === (name ?? "").trim().toLowerCase());
  const setContact = (k: string, v: string) => {
    const p = person(v);
    if (!p) return set(k, v);
    const before = person(s.fields.contact_name);
    const fill = (key: "contact_title" | "contact_email" | "contact_phone", was: string | null | undefined, to: string | null) => {
      const now = (s.fields[key] ?? "").trim();
      return !now || now === (was ?? "").trim() ? (to ?? "") : s.fields[key];
    };
    change({
      ...s,
      fields: {
        ...s.fields,
        contact_name: v,
        contact_title: fill("contact_title", before?.title, p.title),
        contact_email: fill("contact_email", before?.email, p.email),
        contact_phone: fill("contact_phone", before?.phone, p.phone),
      },
    });
  };

  const persist = async (auto = false) => {
    const at = edits.current;
    const sent = s;
    const changed = changedSince(base, sent);
    const sentShort = shortName;
    let r: { ok: boolean; message: string };
    try {
      const shortSaved = saveShort && sentShort.trim() !== baseShort.trim() ? await saveShort(sentShort) : null;
      r = shortSaved ?? { ok: true, message: "" };
      if (r.ok) setBaseShort(sentShort);
      if (r.ok) r = nothingChanged(changed) ? { ok: true, message: "" } : await save(changed);
      if (r.ok) setBase(sent);
      // The short name is the RFP's and saved first: when the rest then fails, say the short name stayed saved.
      else if (shortSaved?.ok) r = { ok: false, message: `The short name is saved. ${r.message}` };
    } catch {
      r = { ok: false, message: "Check your connection and press Save." };
    }
    setMessage(r.ok ? { ok: true, message: auto ? "Saved automatically." : "Saved." } : { ok: false, message: `Not saved. ${r.message}` });
    // A change made while this one was saving is still to save.
    if (r.ok && edits.current === at) {
      setDirty(false);
      router.refresh();
    }
    return r.ok;
  };

  // D-265: the page saves on its own once typing stops, so nothing typed waits on a Save nobody pressed.
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => startSave(async () => void (await persist(true))), AUTOSAVE_MS);
    return () => clearTimeout(t);
    // persist reads `s`, `base` and the short name: a save landing mid-wait moves `base`, so the next save sends only what is still new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, dirty, base, shortName, baseShort]);
  useSaveBeforeLeaving(dirty, () => persist(true), (href) => router.push(href));

  const saved = saving ? (
    <p role="status" className="text-table text-muted-foreground">
      Saving…
    </p>
  ) : (
    message &&
    (message.ok ? (
      <p role="status" className="text-table">
        {message.message}
      </p>
    ) : (
      <FormError>{message.message}</FormError>
    ))
  );

  // D-269: Signet's read of what the RFP asks, once per part; advisory, apart from Still to fill.
  const openIn = (v?: RfpAsksView | null) => (v && v.checked_at ? v.asks.filter((a) => a.kind === "content" && a.state === "missing").length : 0);
  const asksLines = [
    { part: "letter", id: "proposal-letter-asks", n: openIn(asks?.letter) },
    { part: "summary", id: "proposal-summary-asks", n: summary.on ? openIn(asks?.summary) : 0 },
  ].filter((l) => l.n > 0);
  const rail = (
    <>
      <RailBlock id="proposal-what" label="This file">
        <p className="text-table font-semibold tabular-nums">
          {/* X-12 (PR 6): a side card's first line is a value at 600, not the page's lead. Rule 6: the drafted count is the stage bar's; this card says only what is left. */}
          {counts.answered < counts.questions ? notDrafted(counts.questions - counts.answered) : counts.questions > 0 ? EVERY_DRAFTED : "No questions to answer"}
        </p>
        <p className="text-table text-pretty text-muted-foreground">
          {s.answers === "approved" ? "Approved answers only; the rest show an empty box to write in. " : ""}{counts.appendices > 0 ? `${counts.appendices.toLocaleString()} ${counts.appendices === 1 ? "appendix" : "appendices"}, one per exhibit.` : "No exhibits."}
        </p>
        {/* D-332: the way in from Draft to the compliance matrix while its tab is hidden; the matrix goes in this file. */}
        <MatrixSwitchLine rfpId={rfpId} on={matrix.on} after={matrix.after} empty={matrix.empty} canWrite={canWrite} />
      </RailBlock>
      {/* With nothing blank the heading goes, so it never sits over a line that isn't something to fill. */}
      {(dirty || unfilled.length > 0) && (
        <RailBlock id="proposal-fill" label="Still to fill">
          {dirty ? (
            <p className="text-table text-muted-foreground">Save to check again.</p>
          ) : unfilled.length > 8 ? (
            <p className="text-table text-pretty">
              {unfilled.length} fields still to fill.{" "}
              {unfilled.find((u) => u.field) && <a href={`#${FIELD_ID(unfilled.find((u) => u.field)!.field!)}`} className={LINK_ALONE}>Go to the first</a>}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {unfilled.map((u) => (
                <li key={u.label} className="text-table text-pretty">
                  {u.field ? (
                    <a href={`#${FIELD_ID(u.field)}`} className={LINK_ALONE}>
                      {u.label}
                    </a>
                  ) : (
                    <span className="text-muted-foreground">{u.label}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-meta text-pretty text-muted-foreground">A blank field shows in the file as its [bracket].</p>
        </RailBlock>
      )}
      {/* D-265: the act is Confirm words, so Signet's draft has its own heading. Advisory; the download never waits on it. */}
      {(letterSignets || (summary.on && signets)) && (
        <RailBlock id="proposal-confirm" label="To confirm">
          {letterSignets && (
            <p className="text-table text-pretty">
              <a href={`#${FIELD_ID("letter_body")}`} className="underline-offset-2 hover:underline focus-visible:focus-ring">
                Letter
              </a>{" "}
              is Signet&apos;s draft, not confirmed yet.
            </p>
          )}
          {summary.on && signets && (
            <p className="text-table text-pretty">
              <a href={`#${FIELD_ID("summary")}`} className="underline-offset-2 hover:underline focus-visible:focus-ring">
                Executive summary
              </a>{" "}
              is Signet&apos;s draft, not confirmed yet.
            </p>
          )}
        </RailBlock>
      )}
      {asksLines.length > 0 && (
        <RailBlock id="proposal-asks" label="What the RFP asks for">
          <ul className="flex flex-col gap-1">
            {asksLines.map((l) => (
              <li key={l.part} className="text-table">
                <a href={`#${l.id}`} className={LINK_ALONE}>
                  Not in the {l.part}: {l.n}
                </a>
              </li>
            ))}
          </ul>
          <p className="text-meta text-pretty text-muted-foreground">
            {asks?.letter?.stale || asks?.summary?.stale ? "From Signet's last read; the words changed since. " : "Signet's read of the saved words. "}It never stops you from making the file.
          </p>
        </RailBlock>
      )}
      <div className="flex flex-col items-start gap-2 border-t border-divider pt-4">
        <div className="flex flex-wrap items-center gap-2">
          {/* Below 56rem Save sits at the end of the form instead, so the page keeps one primary and one save line. */}
          <Button type="submit" pending={saving} className="hidden @4xl:inline-flex">
            Save
          </Button>
          {canDownload && (
            <Button
              type="button"
              variant="outline"
              pending={continuing}
              onClick={() =>
                startContinue(async () => {
                  if (dirty && !(await persist())) return;
                  router.push(`/rfps/${rfpId}/export`);
                })
              }
            >
              Continue to Export
            </Button>
          )}
        </div>
        <div className="hidden @4xl:block">{saved}</div>
        {/* D-414 (B2): the way back for a copy edited in Word is the upload on Export. */}
        {canDownload && !closed && (
          <TextLink href={`/rfps/${rfpId}/export#s-word`} className="text-table">
            Edited in Word? Upload the copy
          </TextLink>
        )}
      </div>
    </>
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        startSave(async () => void (await persist()));
      }}
    >
      <StageColumns rail={rail} railLabel="What the proposal holds and the download">
        <div className="flex flex-col gap-card-gap">
          <Section n={1} id="proposal-look" title="Template and look">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={ids.template} className="text-table">
                Template
              </label>
              <ChoiceSelect
                id={ids.template}
                value={s.template}
                onValueChange={(v) => {
                  const next = templates.find((t) => t.id === v);
                  if (!next) return;
                  change({ ...s, template: v, lockup: next.lockups ? s.lockup : "tsi", fields: { ...s.fields, signer_name: next.signers[0].name, signer_title: next.signers[0].title } });
                }}
                options={templates.map((t) => ({ value: t.id, label: t.label }))}
              />
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-table">Cover</legend>
              <Segmented
                label="Cover"
                value={s.cover}
                onValueChange={(v) => change({ ...s, cover: v })}
                options={[
                  { value: "editorial", label: "Light editorial" },
                  { value: "full_bleed", label: "Dark full-bleed" },
                ]}
              />
            </fieldset>
            {tpl.lockups && (
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-table">Cover logo</legend>
                <Segmented label="Cover logo" value={s.lockup} onValueChange={(v) => change({ ...s, lockup: v })} options={lockups.map((l) => ({ value: l.id, label: l.label }))} />
                <p className="text-meta text-muted-foreground">The line of business lockup on the light cover, from the TSI brand guidelines.</p>
              </fieldset>
            )}
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-table">Answers</legend>
              <Segmented
                label="Answers"
                value={s.answers}
                onValueChange={(v) => change({ ...s, answers: v })}
                options={[
                  { value: "latest", label: "Latest" },
                  { value: "approved", label: "Approved only" },
                ]}
              />
            </fieldset>
          </Section>

          <Section n={2} id="proposal-cover" title="Cover">
            <Text k="response_title" label="Cover title" placeholder="Revenue recovery for Acme Health" {...field} />
            <Text k="client" label="Client name" {...field} />
            {/* D-415: a writer sets the short name here; it is the RFP's, so the drafts use it too. */}
            {saveShort ? (
              <Text k="client_short" label="Short name" optional placeholder="the City" hint="As it reads in a sentence, such as “the City” or “FAU”. The proposal names the client in full first, then uses this." {...shortField} />
            ) : (
              clientShort?.trim() && <p className="text-meta text-pretty text-muted-foreground">Short name: “{clientShort.trim()}”.</p>
            )}
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="rfp_number" label="RFP number" optional hint={`Without “${rfxWord} No.”: the template writes that. Left blank, the file leaves out the number line.`} {...field} />
              <Text k="submitted_on" label="Date" placeholder="January 5, 2027" {...field} />
            </div>
            <Text k="rfp_title" label="RFP title" {...field} />
          </Section>

          <Section n={3} id="proposal-letter" title="Letter">
            {asks?.letter && <RfpAsks view={asks.letter} part="letter" rfpId={rfpId} acts={asks.acts} />}
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="buyer_name" label="To" optional hint="The contact the RFP names, else the CRM's RFP contact. Left blank, the letter has no To line." {...field} />
              <Text k="buyer_title" label="Their title" optional {...field} />
            </div>
            <Text k="buyer_org" label="Organization" {...field} />
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="buyer_address" label="Street address" optional {...field} />
              <Text k="buyer_city" label="City, province or state, and postal code" optional {...field} />
            </div>
            <Text k="salutation" label="Dear" placeholder="Ms. Rivera" hint="With no named person, “Evaluation Committee”." {...field} />
            {/* D-414: the letter's body is one box, from after “Dear …” to the template's own closing words. */}
            <Text
              k="letter_body"
              label="Letter"
              placeholder="A blank line starts a new paragraph."
              suggested={letterSignets}
              hint={
                letterFrom ? (
                  <>
                    The RFP asks for its own cover letter in{" "}
                    <TextLink inline href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(letterFrom.requirement_id)}`}>
                      {letterFrom.label ? `question ${letterFrom.label}` : "its cover letter question"}
                    </TextLink>
                    , so Signet does not draft this one.
                  </>
                ) : letterSignets ? (
                  <>Signet&apos;s draft from {letterDraft!.answers.toLocaleString()} answers. Once you change it or confirm it, Signet leaves it.</>
                ) : undefined
              }
              area
              rows={10}
              {...field}
            />
            {!letterFrom && redraftLetter && letterDraft && (
              <SignetDraft view={letterDraft} what="the letter" rfpId={rfpId} redraft={redraftLetter} confirm={confirmLetter} myName={myName} signets={letterSignets} untouched={letterUntouched} dirty={dirty} persist={() => persist()} />
            )}
            <div className="grid gap-3 @lg:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ids.signer} className="text-table">
                  Signed by
                </label>
                <ChoiceSelect
                  id={ids.signer}
                  value={s.fields.signer_name}
                  onValueChange={(v) => {
                    const who = tpl.signers.find((p) => p.name === v);
                    if (who) change({ ...s, fields: { ...s.fields, signer_name: who.name, signer_title: who.title } });
                  }}
                  options={tpl.signers.map((p) => ({ value: p.name, label: p.note ? `${p.name}, ${p.note}` : p.name }))}
                />
              </div>
              <Text k="signer_title" label="Signer's title" {...field} />
            </div>
          </Section>

          <Section n={4} id="proposal-contact" title="TSI contact">
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="contact_name" label="Name" {...field} set={setContact} list={people.length > 0 ? peopleList : undefined} />
              {people.length > 0 && (
                <datalist id={peopleList}>
                  {people.map((p, i) => (
                    <option key={i} value={p.name} />
                  ))}
                </datalist>
              )}
              <Text k="contact_title" label="Title" optional {...field} />
              <Text k="contact_email" label="Email" {...field} />
              <Text k="contact_phone" label="Phone" optional {...field} />
            </div>
          </Section>

          <Section n={5} id="proposal-summary" title="Executive summary">
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-table">Include an executive summary?</legend>
              {/* Its own row, so the pill measures against its own width, not the legend's. */}
              <div>
              <Segmented
                label="Include an executive summary?"
                value={summary.on ? "yes" : "no"}
                onValueChange={(v) => setSummary({ on: v === "yes" })}
                options={[
                  { value: "yes", label: "Yes" },
                  { value: "no", label: "No" },
                ]}
              />
              </div>
              {!summary.on && (
                <p className="text-meta text-pretty text-muted-foreground">
                  The file leaves out the executive summary page, its proof points with it.
                  {asks?.summary?.from[0] ? ` The RFP asks for one${asks.summary.from[0].label ? `, in §${asks.summary.from[0].label}` : ""}.` : ""}
                </p>
              )}
            </fieldset>
            {summary.on && (
              <SummaryLimit
                pages={summary.pages}
                set={(pages) => setSummary({ pages })}
                said={!!s.summary}
                saidBy={summarySaidBy}
                read={summaryRead}
                rfpId={rfpId}
                confirm={() => setSummary({})}
              />
            )}
            {summary.on && (
              <>
            {asks?.summary && <RfpAsks view={asks.summary} part="summary" rfpId={rfpId} acts={asks.acts} />}
            <Text k="lead" label="Lead sentence" hint="The single most important reason this team is the right partner. It opens the executive summary." area rows={2} suggested={signets} {...field} />
            <Text
              k="summary"
              label="Executive summary"
              suggested={signets}
              hint={
                <>
                  {summaryFrom ? (
                    <>
                      From the answer to <TextLink inline href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(summaryFrom.requirement_id)}`}>{summaryFrom.label ? `question ${summaryFrom.label}` : "the RFP's executive summary question"}</TextLink>
                      {summaryFrom.page_limit ? `, drafted to its ${summaryFrom.page_limit.toLocaleString()}-page limit` : ""}.{" "}
                    </>
                  ) : signets ? (
                    <>Signet&apos;s draft, from {summaryDraft!.answers.toLocaleString()} of this RFP&apos;s answers. Read it before it goes out; once you change it or confirm it, it is yours and Signet leaves it.{" "}</>
                  ) : summaryDraft?.writer === "person" || summaryDraft?.writer === "signet" ? (
                    <>This RFP asks for no executive summary of its own. A person wrote this one, so Signet leaves it.{" "}</>
                  ) : (
                    <>Signet drafts this from the answers.{" "}</>
                  )}
                  Left blank, the file keeps the template&apos;s guidance text.
                  <span className="mt-1 block">Type two stars around words for bold and one star for italic. Lines that start with “• ” or “1. ” stay a list.</span>
                </>
              }
              area
              rows={10}
              {...field}
            />
            {!summaryFrom && redraft && summaryDraft && (
              <SignetDraft view={summaryDraft} what="the summary" rfpId={rfpId} redraft={redraft} confirm={confirmWords} myName={myName} signets={signets} untouched={untouched} dirty={dirty} persist={() => persist()} />
            )}
              </>
            )}
          </Section>

          {/* D-263, Nikki: the closing page is its own card, so its line is easy to find and write for each RFP. */}
          <Section n={6} id="proposal-closing" title="Closing page">
            {tpl.closingHeadline && <Text k="closing_headline" label="Closing headline" {...field} />}
            <Text k="closing_line" label="Closing line" placeholder="We would welcome a conversation about the transition plan." hint="The last page's one line, written for this RFP, pointing to the next step." area rows={2} {...field} />
          </Section>
        </div>
        {/* The rail holds Save at 56rem and up; below that it sits above the form, so Save rides at the foot of the screen while the form scrolls. */}
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-border bg-surface py-3 @4xl:hidden">
          <Button type="submit" pending={saving}>
            Save
          </Button>
          {saved}
        </div>
      </StageColumns>
    </form>
  );
}
