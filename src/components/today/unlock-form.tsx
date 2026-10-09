"use client";

import { HELP, useMoveOn } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { ActBar, DetailScroll } from "./act-parts";

/** sign_in_locked (G-07a): a super admin who knows it was the person lifts the lock early. */
export function UnlockForm({
  personId,
  name,
  actorName,
  head,
  unlock,
}: {
  personId: string;
  name: string;
  actorName: string;
  head: React.ReactNode;
  unlock: (formData: FormData) => Promise<{ ok: boolean; message: string }>;
}) {
  const moveOn = useMoveOn();

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        moveOn.record(() => unlock(formData), { what: `Unlocked ${name}` });
      }}
    >
      <input type="hidden" name="person_id" value={personId} />
      <DetailScroll>
        {head}
        <p className={`mt-5 max-w-md ${HELP}`}>Unlock only once you know it was {name}. Their password stays the same, and the count of wrong passwords starts again.</p>
      </DetailScroll>
      <ActBar actor={actorName}>
        <SubmitButton missing={null}>Unlock</SubmitButton>
      </ActBar>
    </form>
  );
}
