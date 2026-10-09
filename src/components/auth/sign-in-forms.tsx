"use client";

import { useActionState, useState } from "react";
import type { SignInState } from "@/app/sign-in/actions";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";

/** D-089. The three forms that stand between a person and the workspace: sign in, set a password, set up the first admin. */
type Act = (state: SignInState, fd: FormData) => Promise<SignInState>;
const EMPTY: SignInState = { message: null };

/** React resets a form after its action; what the person typed comes back in `state.values`, so a wrong password keeps the email. */
function Shell({
  act,
  submit,
  children,
}: {
  act: Act;
  submit: string;
  children: (values: Record<string, string>) => React.ReactNode;
}) {
  const [state, action, pending] = useActionState(act, EMPTY);
  const [missing, setMissing] = useState<string | null>(null);
  // Audit B12: the app says what's missing, in its own words and place, rather than the browser's bubble.
  const check = (e: React.FormEvent<HTMLFormElement>) => {
    const empty = [...e.currentTarget.querySelectorAll<HTMLInputElement>("input[required]")].filter((i) => !i.value.trim());
    if (!empty.length) return setMissing(null);
    e.preventDefault();
    const names = empty.map((i) => (i.labels?.[0]?.textContent?.trim().toLowerCase() || "this field").replace(/^your /, "").replace(/^type it again$/, "password again"));
    setMissing(`Enter your ${names.join(" and ")}.`);
    empty[0].focus();
  };
  const message = missing ?? state.message;
  return (
    <form action={action} onSubmit={check} noValidate className="flex flex-col gap-4">
      {children(state.values ?? {})}
      {message && <FormError>{message}</FormError>}
      <Button type="submit" className="mt-1 w-full" pending={pending}>
        {submit}
      </Button>
    </form>
  );
}

export function SignInForm({ act, next }: { act: Act; next: string | null }) {
  return (
    <Shell act={act} submit="Sign in">
      {(v) => (
        <>
          {next && <input type="hidden" name="next" value={next} />}
          <FormField label="Work email">
            <Input
              key={v.email}
              name="email"
              type="email"
              autoComplete="username"
              defaultValue={v.email}
              required
              autoFocus={!v.email}
            />
          </FormField>
          <FormField label="Password">
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus={Boolean(v.email)}
            />
          </FormField>
        </>
      )}
    </Shell>
  );
}

export function SetPasswordForm({
  act,
  token,
  email,
}: {
  act: Act;
  token: string;
  email: string | null;
}) {
  return (
    <Shell act={act} submit="Set password and sign in">
      {() => (
        <>
          <input type="hidden" name="token" value={token} />
          {/* Lets a password manager file the new password under the right email. */}
          <input
            type="email"
            name="username"
            autoComplete="username"
            value={email ?? ""}
            readOnly
            hidden
          />
          <FormField
            label="New password"
            hint="At least 12 characters. A short sentence works well."
          >
            <Input
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
              autoFocus
            />
          </FormField>
          <FormField label="Type it again">
            <Input
              name="confirm"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
            />
          </FormField>
        </>
      )}
    </Shell>
  );
}

export function FirstAdminForm({
  act,
  keyName,
}: {
  act: Act;
  keyName: string;
}) {
  return (
    <Shell act={act} submit="Set up and sign in">
      {(v) => (
        <>
          <FormField label="Your name">
            <Input
              key={`n${v.name}`}
              name="name"
              autoComplete="name"
              defaultValue={v.name}
              required
              autoFocus
            />
          </FormField>
          <FormField
            label="Work email"
            hint="If you're already on People, use the email listed there so your history stays yours."
          >
            <Input
              key={`e${v.email}`}
              name="email"
              type="email"
              autoComplete="username"
              defaultValue={v.email}
              required
            />
          </FormField>
          <FormField label="Your new password" hint="At least 12 characters.">
            <Input
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
            />
          </FormField>
          <FormField
            label={keyName}
            hint="Proves you may set this up. It's the one the team has used until now."
          >
            <Input name="key" type="password" autoComplete="off" required />
          </FormField>
        </>
      )}
    </Shell>
  );
}
