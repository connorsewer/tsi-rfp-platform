"use client";

import { useId, useState } from "react";
import { ActFooter, FIELD_LABEL, HELP, choiceClass, RADIO, LEGEND, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Submit = (rfp_id: string, formData: FormData) => Promise<ActResult>;

const Optional = () => <span className="font-normal text-muted-foreground">(optional)</span>;

/** Post-mortem notes. Either box is enough; both is better. */
export function DebriefForm({ rfpId, actorName = "Nikki Parker", won, submit }: { rfpId: string; actorName?: string; won: boolean; submit: Submit }) {
  const ids = useId();
  const [worked, setWorked] = useState("");
  const [change, setChange] = useState("");
  const [awarded, setAwarded] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => {
    setWorked("");
    setChange("");
    setAwarded("");
  });
  const missing = !worked.trim() && !change.trim() ? "Write what worked, what to change, or both." : null;

  return (
    <form
      id="debrief-form"
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("what_worked", worked);
        fd.set("what_to_change", change);
        fd.set("awarded_to", awarded);
        run(fd, setError);
      }}
    >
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
      {!won && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-awarded`} className={FIELD_LABEL}>
            Awarded to <Optional />
          </label>
          <Input id={`${ids}-awarded`} value={awarded} onChange={(e) => setAwarded(e.target.value)} className="h-8" autoComplete="off" placeholder="Who won, if the client said" />
        </div>
      )}
      <ActFooter act="Record debrief" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/** One answer's mark: reuse as is, or rework first (with what to rework). */
export function MarkAnswerForm({ rfpId, requirementId, current, actorName = "Nikki Parker", submit }: { rfpId: string; requirementId: string; current: "reuse" | "rework" | null; actorName?: string; submit: Submit }) {
  const ids = useId();
  const [mark, setMark] = useState<"" | "reuse" | "rework">("");
  const [note, setNote] = useState("");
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
        <div className="grid gap-1.5 sm:grid-cols-2">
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
