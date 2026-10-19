"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { Button } from "@/components/ui/button";
import { backupNowAction, checkBackupAction } from "./backup-actions";
import { FormError } from "@/components/tsi/form-error";

/** D-165. Back up now, and the restore test: both for a super admin, both safe to press any time. */
export function BackupForm({ hasBackup }: { hasBackup: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [backingUp, startBackup] = useTransition();
  const [checking, startCheck] = useTransition();

  const run = (action: () => Promise<{ ok: boolean; message: string; admin?: boolean }>, start: typeof startBackup) => () => {
    setError(null);
    start(async () => {
      const r = await withAdmin(action)();
      if (!r.ok) setError(r.message);
      else toast(r.message);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <span className="inline-flex flex-wrap items-center gap-3">
        <Button type="button" variant={hasBackup ? "outline" : "default"} pending={backingUp} disabled={checking} onClick={run(backupNowAction, startBackup)}>
          Back up now
        </Button>
        {hasBackup && (
          <Button type="button" variant="outline" pending={checking} disabled={backingUp} onClick={run(checkBackupAction, startCheck)}>
            Test the latest backup
          </Button>
        )}
      </span>
      {error && (
        <FormError className="max-w-md">
          {error}
        </FormError>
      )}
    </div>
  );
}
