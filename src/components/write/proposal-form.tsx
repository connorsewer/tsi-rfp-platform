"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Section } from "@/components/decide/section";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Segmented } from "@/components/tsi/sub-nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Optional } from "@/components/tsi/form-field";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { asClause } from "@/lib/export/proposal/clause";
import { EVERY_DRAFTED, notDrafted } from "@/lib/write/not-drafted";

/**
 * D-177. Draft › Proposal: the whole package in Nikki's branded template. What the app knows is
 * already filled; a person adds what only they can say, and the rail lists what the document
 * would still show as [brackets]. Download saves first, so the file is always what is on screen.
 */

type Fields = Record<string, string>;

export interface ProposalFormSettings {
  template: string;
  cover: string;
  lockup: string;
  answers: string;
  fields: Fields;
}

export interface ProposalFormProps {
  rfpId: string;
  settings: ProposalFormSettings;
  templates: Array<{ id: string; label: string; brand: string; lockups: boolean; closingHeadline: boolean; signers: Array<{ name: string; title: string; note?: string }> }>;
  lockups: Array<{ id: string; label: string }>;
  unfilled: Array<{ field: string | null; label: string }>;
  counts: { questions: number; answered: number; appendices: number };
  fileName: string;
  save: (choices: ProposalFormSettings) => Promise<{ ok: boolean; message: string }>;
  /** The file is a writer's or a super admin's to take (`takesWord`); anyone else reads the page. */
  canDownload?: boolean;
  /** The client's short name from the RFP's details: what the proposal says after the first mention. */
  clientShort?: string | null;
  /** Whether the header's Edit RFP details opens for this person (the RFP layout's rule, D-111); anyone else is told who can. */
  canEditDetails?: boolean;
  /** D-241. The RFP's executive summary question the summary comes from, when it has one. */
  summaryFrom?: { requirement_id: string; label: string | null; page_limit: number | null } | null;
  /** D-241. What the template's "RFP No." reads for this RFP's type: "RFQ", "ITB", "Solicitation". */
  rfxWord?: string;
  /** People, so picking a contact's name fills their title, email and phone. */
  people?: Array<{ name: string; title: string | null; email: string | null; phone: string | null }>;
}

const FIELD_ID = (k: string) => `proposal-${k.replace(/_/g, "-")}`;

function Text({ k, label, hint, preview, fields, set, missing, area, rows, list, optional }: { optional?: boolean; k: string; label: string; hint?: React.ReactNode; preview?: string; fields: Fields; set: (k: string, v: string) => void; missing: Set<string>; area?: boolean; rows?: number; list?: string }) {
  const hintId = useId();
  const common = {
    id: FIELD_ID(k),
    value: fields[k] ?? "",
    "aria-describedby": hint ? hintId : undefined,
    "data-missing": missing.has(k) || undefined,
    // Rule 13: a dashed edge is a suggestion; an empty field keeps its solid border.
    className: cn(area && "min-h-16"),
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={common.id} className="text-table">
        {label}
        {optional && <> <Optional /></>}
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

export function ProposalForm({ rfpId, settings, templates, lockups, unfilled, counts, fileName, save, canDownload = false, clientShort, canEditDetails = false, summaryFrom, rfxWord = "RFP", people = [] }: ProposalFormProps) {
  const router = useRouter();
  const [s, setS] = useState(settings);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, startSave] = useTransition();
  const [continuing, startContinue] = useTransition();
  const ids = { template: useId(), signer: useId() };
  const tpl = templates.find((t) => t.id === s.template) ?? templates[0];
  const missing = new Set(dirty ? [] : unfilled.map((u) => u.field).filter((f): f is string => !!f));

  const change = (next: ProposalFormSettings) => (setS(next), setDirty(true), setMessage(null));
  const set = (k: string, v: string) => change({ ...s, fields: { ...s.fields, [k]: v } });
  const field = { fields: s.fields, set, missing };
  // The letter's sentence as the file will read it, so a clause that doesn't finish it shows here first.
  const reads = (k: string, before: string) => (s.fields[k]?.trim() ? `“${before} ${asClause(s.fields[k])}.”` : undefined);
  const short = clientShort?.trim();
  // The header's More › Edit RFP details opens on ?details=true, so the link lands on the form itself.
  const details = <TextLink href="?details=true">the RFP&apos;s details</TextLink>;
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

  const persist = async () => {
    const r = await save(s);
    setMessage(r);
    if (r.ok) {
      setDirty(false);
      router.refresh();
    }
    return r.ok;
  };

  const saved =
    message &&
    (message.ok ? (
      <p role="status" className="text-table">
        {message.message}
      </p>
    ) : (
      <FormError>{message.message}</FormError>
    ));

  const rail = (
    <>
      <RailBlock id="proposal-what" label="This file">
        <p className="text-title-sm font-semibold tabular-nums">
          {/* Rule 6: the drafted count is the stage bar's; this card says only what is left. */}
          {counts.answered < counts.questions ? notDrafted(counts.questions - counts.answered) : counts.questions > 0 ? EVERY_DRAFTED : "No questions to answer"}
        </p>
        <p className="text-table text-pretty text-muted-foreground">
          {s.answers === "approved" ? "Approved answers only; the rest show an empty box to write in." : "Each answer as it stands now."} {counts.appendices > 0 ? `${counts.appendices.toLocaleString()} ${counts.appendices === 1 ? "appendix" : "appendices"}, one per exhibit.` : "No exhibits, so no appendices."}
        </p>
      </RailBlock>
      <RailBlock id="proposal-fill" label="Still to fill">
        {dirty ? (
          <p className="text-table text-muted-foreground">Save to check again.</p>
        ) : unfilled.length === 0 ? (
          <p className="text-table">Every placeholder is filled.</p>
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
                  <a href={`#${FIELD_ID(u.field)}`} className="underline-offset-2 hover:underline focus-visible:focus-ring">
                    {u.label}
                  </a>
                ) : (
                  <span className="text-muted-foreground">{u.label}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-meta text-pretty text-muted-foreground">Anything left shows in the file as its [bracket], exactly as the template wrote it, so nothing is guessed.</p>
      </RailBlock>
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
        {canDownload && (
          <>
            <p className="text-meta text-pretty text-muted-foreground">Continue saves your changes first, then the file is on Export. {fileName}</p>
            {/* Change 17: the Word note sits under the download's disclosure, not beside the button. */}
            <details className="group">
              <summary className="w-fit cursor-default rounded-xs text-meta text-muted-foreground hover:text-foreground focus-visible:focus-ring">About the file</summary>
              <p className="pt-1 text-meta text-pretty text-muted-foreground">Word asks to update the table of contents when it opens; say yes. Edit the answers in their boxes and upload the file on Submit › Export to bring the changes back.</p>
            </details>
          </>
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
            <Text k="response_title" label="Cover title" hint="The large line on the cover, in the client's terms: “Revenue recovery for Acme Health”." {...field} />
            <Text
              k="client"
              label="Client name"
              hint={
                short ? (
                  canEditDetails ? <>Full on the cover and in the letter, then “{short}”. Change the short name in {details}.</> : <>Full on the cover and in the letter, then “{short}”. A super admin changes the short name in the RFP&apos;s details.</>
                ) : (
                  canEditDetails ? <>Written in full each time. Set a short name in {details} to use it after the first mention.</> : <>Written in full each time. A super admin can set a short name in the RFP&apos;s details to use after the first mention.</>
                )
              }
              {...field}
            />
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="rfp_number" label="RFP number" optional hint={`Without “${rfxWord} No.”: the template writes that. Left blank, the number line goes.`} {...field} />
              <Text k="submitted_on" label="Date" hint="As it should read, like January 5, 2027." {...field} />
            </div>
            <Text k="rfp_title" label="RFP title" {...field} />
          </Section>

          <Section n={3} id="proposal-letter" title="Letter">
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="buyer_name" label="To" optional hint="The contact the RFP names, else the CRM's RFP contact. Left blank, the letter has no To line." {...field} />
              <Text k="buyer_title" label="Their title" optional {...field} />
            </div>
            <Text k="buyer_org" label="Organization" {...field} />
            <div className="grid gap-3 @lg:grid-cols-2">
              <Text k="buyer_address" label="Street address" optional {...field} />
              <Text k="buyer_city" label="City, state and ZIP" optional {...field} />
            </div>
            <Text k="salutation" label="Dear" hint="“Ms. Rivera” or “Dr. Rivera”. With no named person, “Evaluation Committee”." {...field} />
            <Text
              k="outcome"
              label="What the client is buying"
              hint={`Finishes “The pages that follow lay out how ${tpl.brand} will …”: start with what ${tpl.brand} will do, like “take over medical billing and credentialing”.`}
              preview={reads("outcome", `…how ${tpl.brand} will`)}
              area
              rows={2}
              {...field}
            />
            <Text k="goal" label="The client's goal or pressure point" hint="Finishes “[Client] is working to …”." preview={reads("goal", `${s.fields.client?.trim() || "[Client]"} is working to`)} area rows={2} {...field} />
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
            <p className="text-table text-pretty text-muted-foreground">On the letter and the closing page. The CRM&rsquo;s deal owner, or the RFP lead when the CRM names none. Pick a name from People and their title, email and phone are filled in.</p>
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
            <Text k="lead" label="Lead sentence" hint="The single most important reason this team is the right partner. It opens the executive summary." area rows={2} {...field} />
            <Text
              k="summary"
              label="Executive summary"
              optional
              hint={
                <>
                  {summaryFrom ? (
                    <>
                      From the answer to <TextLink href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(summaryFrom.requirement_id)}`}>{summaryFrom.label ? `question ${summaryFrom.label}` : "the RFP's executive summary question"}</TextLink>
                      {summaryFrom.page_limit ? `, drafted to its ${summaryFrom.page_limit.toLocaleString()}-page limit` : ""}.{" "}
                    </>
                  ) : (
                    <>
                      This RFP has no executive summary question. To have Signet draft one from the other answers, add a question named “Executive summary” on <TextLink href={`/rfps/${rfpId}/requirements`}>Requirements</TextLink> and give it a page limit.{" "}
                    </>
                  )}
                  Left blank, the template&apos;s guidance stays for you to replace in Word.
                  <span className="mt-1 block">**Bold**, *italic*, and lines starting “• ” or “1. ” keep their look.</span>
                </>
              }
              area
              rows={10}
              {...field}
            />
          </Section>

          {/* D-263, Nikki: the closing page is its own card, so its line is easy to find and write for each RFP. */}
          <Section n={6} id="proposal-closing" title="Closing page">
            {tpl.closingHeadline && <Text k="closing_headline" label="Closing headline" {...field} />}
            <Text k="closing_line" label="Closing line" hint="The last page's one line, written for this RFP, pointing to the next step: “We'd welcome a conversation about the transition plan.”" area rows={2} {...field} />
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
