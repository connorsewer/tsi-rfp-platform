"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { openFeedback } from "./send-feedback";

type Done = { ok: true } | { ok: false; message: string };

/** D-239. A reply on a feedback note: the sender's follow-up, or an answer with where it stands from whoever answers. */
export function FeedbackReply({ note_id, answers, status, statuses }: { note_id: string; answers: boolean; status: string; statuses: Array<{ value: string; label: string }> }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [next, setNext] = useState(status);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const ids = { body: useId(), status: useId() };
  const changed = answers && next !== status;

  const send = async () => {
    if (!body.trim() && !changed) return setError(answers ? "Write an answer, or change where it stands." : "Write your reply first.");
    setPending(true);
    setError(null);
    let r: Done;
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(note_id)}/reply`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: body.trim() || null, status: changed ? next : null }),
      });
      r = (await res.json()) as Done;
    } catch {
      r = { ok: false, message: "That reply wasn't sent: the connection dropped. Try again." };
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
        {answers ? "Answer" : "Reply"}
      </label>
      <Textarea id={ids.body} value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={4000} placeholder={answers ? "Answer" : "Reply"} />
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
          {answers ? "Send answer" : "Send reply"}
        </Button>
      </div>
    </form>
  );
}

/** The page's own Send feedback button: the same box as the top bar's. */
export function NewFeedbackButton() {
  return (
    <Button type="button" onClick={() => openFeedback()}>
      Send feedback
    </Button>
  );
}
