"use client";

import { useUndo, useHeld } from "@/components/shell/undo";
import type { ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

/**
 * Signet Lite B6: one press sends one expert every question waiting for them that this list shows. The
 * questions' words are on the page above the button, and the button names the count and the person. The
 * press waits 6 s with Undo (D-522) before anything is approved or sent; the toast says "Sent" only after
 * the act returned ok. The Sign-off page places this same component on each expert's group.
 */
export function SendToExpert({
  rfpId,
  person,
  questions,
  send,
  onLink,
}: {
  rfpId: string;
  person: { id: string; name: string };
  /** The questions waiting for this person, as shown, in order. The press sends exactly these. */
  questions: Array<{ id: string; subject: string }>;
  send: (
    rfp_id: string,
    sme_person_id: string,
    sme_question_ids: string[],
  ) => Promise<ActResult>;
  /** A new link is shown once, to copy, when nothing was emailed. */
  onLink?: (link: {
    path: string;
    expires_at?: string;
    emailed_to?: string | null;
  }) => void;
}) {
  const { hold } = useUndo();
  const key = `send-to-expert:${rfpId}:${person.id}`;
  const held = useHeld(key);
  const n = questions.length;
  const words = `${n} ${n === 1 ? "question" : "questions"}`;
  const ids = questions.map((q) => q.id);
  return (
    <section aria-labelledby={`${key}-h`} className="flex flex-col gap-2">
      <h3 id={`${key}-h`} className="text-table font-semibold">
        {person.name} has {words} waiting
      </h3>
      <ol className="flex list-decimal flex-col gap-1 ps-5 text-table">
        {questions.map((q) => (
          <li key={q.id}>{q.subject}</li>
        ))}
      </ol>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={held}
          onClick={() =>
            hold({
              key,
              message: `Sending ${words} to ${person.name}`,
              commit: () => send(rfpId, person.id, ids),
              onCommitted: (r) => {
                const made = r as ActResult;
                if (made.path)
                  onLink?.({
                    path: made.path,
                    expires_at: made.expires_at,
                    emailed_to: made.emailed_to,
                  });
                toast(r.message);
              },
            })
          }
        >
          {held
            ? `Sending ${words} to ${person.name}`
            : `Send ${words} to ${person.name}`}
        </Button>
      </div>
    </section>
  );
}
