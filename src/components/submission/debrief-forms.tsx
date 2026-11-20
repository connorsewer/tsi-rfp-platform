"use client";

import { Optional } from "@/components/tsi/form-field";
import { useId, useState } from "react";
import { ActFooter, FIELD_LABEL, HELP, choiceClass, LEGEND, TOUCH_BOX, TOUCH_ROW, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Submit = (rfp_id: string, formData: FormData) => Promise<ActResult>;


export interface DebriefDraft {
  debrief_id: string;
  what_worked: string | null;
  what_to_change: string | null;
  awarded_to: string | null;
  /** D-194 3c: the award, as the notice or tabulation words it. */
  award_value: string | null;
  award_price: string | null;
  award_bidders: number | null;
}

/** Where the award details came from: the pasted read, opened in the evidence panel. Never an input. */
export interface AwardFrom {
  label: string;
  href: string;
}

/** Post-mortem notes. Either box is enough; both is better. With `initial`, it edits that debrief. */
export function DebriefForm({
  rfpId,
  actorName = "Nikki Parker",
  won,
  submit,
  initial,
  suggested,
  from,
  primary = true,
}: {
  rfpId: string;
  actorName?: string;
  won: boolean;
  /** False while another act on the page is its one primary (the outcome, before one is recorded): the button is outlined and shows no key. */
  primary?: boolean;
  submit: Submit;
  initial?: DebriefDraft;
  /** D-118: a new debrief filled in from the notes a person pasted. */
  suggested?: Omit<DebriefDraft, "debrief_id">;
  /** The read the award details were filled from, with what it was ("notice", "notes"). */
  from?: AwardFrom & { kind: string };
}) {
  const ids = useId();
  const start = initial ?? suggested;
  const [worked, setWorked] = useState(start?.what_worked ?? "");
  const [change, setChange] = useState(start?.what_to_change ?? "");
  const [awarded, setAwarded] = useState(start?.awarded_to ?? "");
  const [value, setValue] = useState(start?.award_value ?? "");
  const [price, setPrice] = useState(start?.award_price ?? "");
  const [bidders, setBidders] = useState(start?.award_bidders?.toString() ?? "");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => {
    if (initial) return;
    setWorked("");
    setChange("");
    setAwarded("");
    setValue("");
    setPrice("");
    setBidders("");
  });
  const filled = !!(start?.award_value || start?.award_price || start?.award_bidders);
  const count = bidders.trim();
  const badCount = !!count && !/^[1-9]\d?$/.test(count);
  const same =
    !!initial &&
    worked.trim() === (initial.what_worked ?? "") &&
    change.trim() === (initial.what_to_change ?? "") &&
    awarded.trim() === (initial.awarded_to ?? "") &&
    value.trim() === (initial.award_value ?? "") &&
    price.trim() === (initial.award_price ?? "") &&
    count === (initial.award_bidders?.toString() ?? "");
  const missing = badCount
    ? "Bidders is a whole number from 1 to 99."
    : !worked.trim() && !change.trim() && !awarded.trim() && !value.trim() && !price.trim() && !count
      ? "Write what worked, what to change, or the award."
      : same
        ? "Change something to save."
        : null;

  return (
    <form
      id={initial ? undefined : "debrief-form"}
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        if (initial) fd.set("debrief_id", initial.debrief_id);
        fd.set("what_worked", worked);
        fd.set("what_to_change", change);
        fd.set("awarded_to", awarded);
        fd.set("award_value", value);
        fd.set("award_price", price);
        fd.set("award_bidders", count);
        run(fd, setError);
      }}
    >
      {suggested && <p className={HELP}>Filled in from the notes you pasted. Check it, then record it.</p>}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-worked`} className={FIELD_LABEL}>
          What worked
        </label>
        <Textarea id={`${ids}-worked`} rows={3} value={worked} onChange={(e) => setWorked(e.target.value)} className="min-h-16" placeholder="The Canadian data residency answer and the reference from SGI's peer." />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-change`} className={FIELD_LABEL}>
          What to change next time
        </label>
        <p className={HELP}>The decision package shows this the next time the same issuer or line of business comes up.</p>
        <Textarea id={`${ids}-change`} rows={3} value={change} onChange={(e) => setChange(e.target.value)} className="min-h-16" placeholder="Price the second year separately. Start the security questionnaire in week one." />
      </div>
      {(!won || !!start?.awarded_to) && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-awarded`} className={FIELD_LABEL}>
            Awarded to <Optional />
          </label>
          <Input id={`${ids}-awarded`} value={awarded} onChange={(e) => setAwarded(e.target.value)} autoComplete="off" placeholder="Who won, if the client said" />
        </div>
      )}
      {/* D-194 3c: folded under who won, and open when it has something in it. Text with the unit in words. */}
      <details open={filled} className="group/award">
        <summary className={cn(LINK_ALONE, "w-fit cursor-pointer list-none text-table select-none [&::-webkit-details-marker]:hidden")}>
          Award details <Optional />
        </summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="grid gap-3 @xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem]">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-value`} className={FIELD_LABEL}>
                Award value
              </label>
              <Input id={`${ids}-value`} value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" maxLength={120} placeholder="$1.2M over 3 years" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-price`} className={FIELD_LABEL}>
                Winning price or fee
              </label>
              <Input id={`${ids}-price`} value={price} onChange={(e) => setPrice(e.target.value)} autoComplete="off" maxLength={120} placeholder="18% contingency" aria-describedby={`${ids}-price-help`} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-bidders`} className={FIELD_LABEL}>
                Bidders
              </label>
              <Input id={`${ids}-bidders`} value={bidders} onChange={(e) => setBidders(e.target.value)} autoComplete="off" inputMode="numeric" className="tabular-nums" aria-invalid={badCount || undefined} />
            </div>
          </div>
          <p id={`${ids}-price-help`} className={HELP}>
            As the notice says it, with the unit in words.
          </p>
          {from &&
            (suggested && filled ? (
              // Filled values say so once, naming the read they came from.
              <p className={HELP}>
                Filled from the{" "}
                <TextLink inline href={from.href} scroll={false}>
                  {from.label.replace(/^Pasted/, "pasted")}
                </TextLink>
                . Check and record.
              </p>
            ) : (
              <p className="text-meta text-muted-foreground">
                From{" "}
                <TextLink inline href={from.href} scroll={false}>
                  {from.label}
                </TextLink>
              </p>
            ))}
        </div>
      </details>
      <ActFooter
        act={initial ? "Save debrief" : "Record debrief"}
        primary={primary}
        variant={primary ? undefined : "outline"}
        actorName={actorName}
        pending={pending}
        missing={missing}
        error={error}
        note={initial && " · the debrief keeps its original recorder"}
      />
    </form>
  );
}

export function MarkAnswerForm({
  rfpId,
  requirementId,
  actorName = "Nikki Parker",
  submit,
  suggested,
}: {
  rfpId: string;
  requirementId: string;
  actorName?: string;
  submit: Submit;
  /** D-118: the mark the pasted notes suggest. */
  suggested?: { mark: "reuse" | "rework"; note: string };
}) {
  const ids = useId();
  const [mark, setMark] = useState<"" | "reuse" | "rework">(suggested?.mark ?? "");
  const [note, setNote] = useState(suggested?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => {
    setMark("");
    setNote("");
  });
  const missing = !mark ? "Choose reuse or rework." : mark === "rework" && !note.trim() ? "Say what to rework." : null;

  return (
    <form
      className="flex flex-col gap-3"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("requirement_id", requirementId);
        fd.set("mark", mark);
        fd.set("note", note);
        run(fd, setError);
      }}
    >
      <fieldset>
        <legend className={LEGEND}>For the next bid</legend>
        <div className="grid gap-1.5 @xl:grid-cols-2">
          {(["reuse", "rework"] as const).map((m) => (
            <label key={m} className={cn(choiceClass(mark === m), TOUCH_ROW)}>
              <input type="radio" name={`${ids}-mark`} value={m} checked={mark === m} onChange={() => setMark(m)} className={TOUCH_BOX} />
              <span>{m === "reuse" ? "Reuse as is" : "Rework first"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-note`} className={FIELD_LABEL}>
          {mark === "rework" ? "What to rework" : <>Note <Optional /></>}
        </label>
        <Textarea id={`${ids}-note`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-12" />
      </div>
      <ActFooter act="Record mark" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
