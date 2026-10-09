"use client";

import { useActionState } from "react";
import type { PasswordState } from "@/app/settings/password-actions";
import { FormError } from "@/components/tsi/form-error";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Act = (state: PasswordState, fd: FormData) => Promise<PasswordState>;
const EMPTY: PasswordState = { ok: false, message: null };

/** G-07a. Settings › Team: the signed-in person's own password. */
export function ChangePasswordForm({ act, email }: { act: Act; email: string | null }) {
  const [state, action, pending] = useActionState(act, EMPTY);
  return (
    <form action={action} className="flex max-w-sm flex-col gap-4">
      {/* Lets a password manager file the new password under the right email. */}
      <input type="email" name="username" autoComplete="username" value={email ?? ""} readOnly hidden />
      <FormField label="Current password">
        <Input name="current" type="password" autoComplete="current-password" required />
      </FormField>
      <FormField label="New password" hint="At least 12 characters. A short sentence works well.">
        <Input name="password" type="password" autoComplete="new-password" minLength={12} required />
      </FormField>
      <FormField label="Type it again">
        <Input name="confirm" type="password" autoComplete="new-password" minLength={12} required />
      </FormField>
      {state.message &&
        (state.ok ? (
          <p role="status" className="text-table text-muted-foreground">
            {state.message}
          </p>
        ) : (
          <FormError>{state.message}</FormError>
        ))}
      <Button type="submit" className="w-fit" pending={pending}>
        Change password
      </Button>
    </form>
  );
}
