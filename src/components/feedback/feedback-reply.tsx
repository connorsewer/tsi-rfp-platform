"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { answerFeedbackAction } from "@/app/feedback/actions";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Done = { ok: true } | { ok: false; message: string };

/** D-239. An answer on a feedback note: the sender's follow-up, or the team's answer with where it stands (only a super admin sets that). */
export function FeedbackReply({ note_id, answers, status, statuses }: { note_id: string; answers: boolean; status: string; statuses: Array<{ value: string; label: string }> }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [next, setNext] = useState(status);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const ids = { body: useId(), status: useId() };
  const changed = answers && next !== status;

  const send = async () => {
    if (!body.trim() && !changed) return setError(answers ? "Write an answer, or change where it stands." : "Write your answer first.");
    setPending(true);
    setError(null);
    let r: Done;
    try {
      r = await answerFeedbackAction(note_id, { body: body.trim() || null, status: changed ? next : null });
    } catch {
      r = { ok: false, message: "That answer was not sent: the connection was lost. Try again." };
    }
    setPending(false);
    if (!r.ok) return setError(r.message);
    setBody("");
    router.refresh();
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label htmlFor={ids.body} className="sr-only">
        Answer
      </label>
      <Textarea id={ids.body} value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={4000} placeholder="Answer" />
      {error && <FormError className="text-pretty">{error}</FormError>}
      <div className="flex flex-wrap items-center gap-2">
        {answers && (
          <>
            <label htmlFor={ids.status} className="text-meta text-muted-foreground">
              Where it stands
            </label>
            <ChoiceSelect id={ids.status} value={next} onValueChange={setNext} options={statuses} className="w-48" />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" pending={pending} className="ml-auto">
          Send answer
        </Button>
      </div>
    </form>
  );
}
