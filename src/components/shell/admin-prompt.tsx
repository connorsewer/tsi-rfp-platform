"use client";

import { useEffect, useState } from "react";
import { unlockAdmin } from "@/app/admin-actions";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { ADMIN_HOURS } from "@/lib/shell/admin-hours";

/**
 * Asks for the admin password when a super-admin edit is refused (src/lib/shell/admin-gate.ts),
 * then lets the edit try again. Mounted once in the shell; `withAdmin` wraps an act.
 */
type Result = { ok: boolean; message: string; admin?: boolean };

let ask: ((resolve: (ok: boolean) => void) => void) | null = null;

function askAdminPassword(): Promise<boolean> {
  return new Promise((resolve) => (ask ? ask(resolve) : resolve(false)));
}

/** The act, and once more after the password if it came back refused for want of it. */
export function withAdmin<A extends unknown[], R extends Result>(act: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R> => {
    const r = await act(...args);
    if (r.ok || !r.admin || !(await askAdminPassword())) return r;
    return act(...args);
  };
}

export function AdminPrompt() {
  const [waiting, setWaiting] = useState<((ok: boolean) => void) | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Not a transition: the refused edit's own transition is still waiting on this dialog, and
  // React would hold both pending until both end.
  const [pending, setPending] = useState(false);

  useEffect(() => {
    ask = (resolve) => {
      setPassword("");
      setError(null);
      setWaiting(() => resolve);
    };
    return () => {
      ask = null;
    };
  }, []);

  const finish = (ok: boolean) => {
    waiting?.(ok);
    setWaiting(null);
  };

  return (
    <Dialog open={waiting !== null} onOpenChange={(open) => !open && finish(false)}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!password || pending) return;
            setPending(true);
            void unlockAdmin(password).then((r) => {
              setPending(false);
              if (!r.ok) return setError(r.message);
              finish(true);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Admin password</DialogTitle>
            <DialogDescription>Only a super admin can change this. The password unlocks admin edits in this browser for {ADMIN_HOURS} hours.</DialogDescription>
          </DialogHeader>
          <FormField label="Password">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
          </FormField>
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => finish(false)}>
              Cancel
            </Button>
            <SubmitButton missing={password ? null : "Type the password."} pending={pending} keys={null} primary={false} hintClassName="self-center sm:order-first sm:mr-auto">
              Unlock
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
