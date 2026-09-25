"use client";

import { Optional } from "@/components/tsi/form-field";
import { useId, useState } from "react";
import { ActFooter, FIELD_LABEL, HELP, choiceClass, RADIO, LEGEND, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Submit = (rfp_id: string, formData: FormData) => Promise<ActResult>;


/** An earlier debrief, opened for editing in place (audit AE-2). */
export interface DebriefDraft {
  debrief_id: string;
  what_worked: string | null;
  what_to_change: string | null;
  awarded_to: string | null;
}

/** Post-mortem notes. Either box is enough; both is better. With `initial`, it edits that debrief. */
export function DebriefForm({
  rfpId,
  actorName = "Nikki Parker",
  won,
  submit,
  initial,
  suggested,
}: {
  rfpId: string;
  actorName?: string;
  won: boolean;
  submit: Submit;
  initial?: DebriefDraft;
  /** D-118: a new debrief filled in from the notes a person pasted. */
  suggested?: Omit<DebriefDraft, "debrief_id">;
}) {
  const ids = useId();
  const start = initial ?? suggested;
  const [worked, setWorked] = useState(start?.what_worked ?? "");
  const [change, setChange] = useState(start?.what_to_change ?? "");
  const [awarded, setAwarded] = useState(start?.awarded_to ?? "");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => {
    if (initial) return;
    setWorked("");
    setChange("");
    setAwarded("");
  });
  const same = !!initial && worked.trim() === (initial.what_worked ?? "") && change.trim() === (initial.what_to_change ?? "") && awarded.trim() === (initial.awarded_to ?? "");
  const missing = !worked.trim() && !change.trim() ? "Write what worked, what to change, or both." : same ? "Change something to save." : null;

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
      <ActFooter
        act={initial ? "Save debrief" : "Record debrief"}
        actorName={actorName}
        pending={pending}
        missing={missing}
        error={error}
        note={initial && " · the debrief keeps its original recorder"}
      />
    </form>
  );
}

/** One answer's mark: reuse as is, or rework first (with what to rework). */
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
            <label key={m} className={choiceClass(mark === m)}>
              <input type="radio" name={`${ids}-mark`} value={m} checked={mark === m} onChange={() => setMark(m)} className={RADIO} />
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
