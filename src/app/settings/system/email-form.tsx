"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { sendTestEmailAction, setEmailOnAction, setEmailOwnerAction } from "./email-actions";

/**
 * D-142. Turn email on or off, send a test, and (a super admin) pick who owns the setting.
 * Every act asks for the admin password when sign-in is off, like the other super-admin acts.
 */
export function EmailForm({
  on,
  ownerId,
  people,
  canPickOwner,
}: {
  on: boolean;
  ownerId: string | null;
  people: Array<{ id: string; name: string }>;
  canPickOwner: boolean;
}) {
  const router = useRouter();
  const [toggling, startToggle] = useTransition();
  const [testing, startTest] = useTransition();
  const [picking, startPick] = useTransition();

  const run = (start: typeof startToggle, act: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await act();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-4">
      <span className="inline-flex flex-wrap items-center gap-3">
        <Button type="button" variant={on ? "outline" : "default"} pending={toggling} onClick={() => run(startToggle, withAdmin(() => setEmailOnAction(!on)))}>
          {on ? "Turn off" : "Turn on"}
        </Button>
        <Button type="button" variant="ghost" pending={testing} onClick={() => run(startTest, withAdmin(sendTestEmailAction))}>
          Send me a test
        </Button>
      </span>
      {canPickOwner && (
        <div className="flex max-w-sm flex-col gap-1.5">
          <span aria-hidden className="text-table">
            Owner
          </span>
          <ChoiceSelect
            aria-label="Owner"
            value={ownerId ?? ""}
            placeholder="Choose the owner"
            options={people.map((p) => ({ value: p.id, label: p.name }))}
            onValueChange={(id) => id && id !== ownerId && run(startPick, withAdmin(() => setEmailOwnerAction(id)))}
          />
          {picking && <span className="text-meta text-muted-foreground">Saving…</span>}
        </div>
      )}
    </div>
  );
}
