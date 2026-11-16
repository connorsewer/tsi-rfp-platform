"use client";

import { Check, Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SubmitButton } from "@/components/tsi/submit-button";
import { INVITE_DAYS } from "@/lib/auth/invite";

/**
 * D-089. Settings › Workspace (only there), one cell per person. Nobody signs in until a super admin makes them a
 * link here; the cell then says their role, and its menu changes it, signs them out, or turns
 * sign-in off for them. Nothing is emailed: the link is copied and sent by hand, once.
 */
type Result = { ok: boolean; message: string; link?: string };
type Act = (fd: FormData) => Promise<Result>;
type Role = "super_admin" | "writer" | "viewer";
export interface AccountView {
  role: Role;
  state: "invited" | "active" | "expired" | "off";
}
export interface SignInActs {
  invite: Act;
  setRole: Act;
  signOutEverywhere: Act;
  turnOff: Act;
}

export const ROLES: Array<{ value: Role; label: string; hint: string }> = [
  { value: "writer", label: "Writer", hint: "RFP and Library work" },
  { value: "viewer", label: "Viewer", hint: "Sees everything, changes nothing" },
  { value: "super_admin", label: "Super admin", hint: "Everything, plus people, roles, policy and RFP details" },
];
const labelOf = (r: Role) => ROLES.find((x) => x.value === r)?.label ?? r;

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};

export function SignInCell({ personId, name, email, account, isSelf, acts }: { personId: string; name: string; email: string | null; account: AccountView | null; isSelf: boolean; acts: SignInActs }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [inviting, setInviting] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  // A picked role waits for a confirm before it applies.
  const [nextRole, setNextRole] = useState<Role | null>(null);
  const [role, setRoleChoice] = useState<Role>(account?.role ?? "writer");
  const [link, setLink] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");

  const run = (act: Act, values: Record<string, string>, after?: (r: Result) => void) =>
    start(async () => {
      const r = await act(form({ person_id: personId, ...values }));
      if (!r.ok) return void toast.error(r.message);
      if (r.link) setLink(r.link);
      else toast(r.message);
      after?.(r);
      router.refresh();
    });

  const openInvite = () => {
    setRoleChoice(account?.role ?? "writer");
    setNewEmail("");
    setLink(null);
    setInviting(true);
  };

  const text = !account
    ? "Invite"
    : account.state === "off"
      ? "Off"
      : account.state === "expired"
        ? `${labelOf(account.role)} · link ran out`
        : account.state === "invited"
          ? `${labelOf(account.role)} · invited`
          : labelOf(account.role);
  const quiet = !account || account.state === "off" || account.state === "expired";
  const trigger = "-mr-1.5 inline-block max-w-full truncate rounded-sm px-1.5 py-0.5 text-right hover:bg-surface-subtle focus-visible:focus-ring data-popup-open:bg-surface-subtle";

  return (
    <>
      {!account || account.state === "off" ? (
        <button type="button" onClick={openInvite} aria-label={`Invite ${name} to sign in`} className={`${trigger} text-tertiary hover:text-foreground`}>
          {account ? "Off · invite again" : text}
        </button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`Sign-in for ${name}: ${text}`} className={`${trigger} ${quiet ? "text-tertiary" : "text-foreground"}`}>
            {text}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Role</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={account.role} onValueChange={(v) => v !== account.role && setNextRole(v as Role)}>
                {ROLES.map((r) => (
                  <DropdownMenuRadioItem key={r.value} value={r.value} closeOnClick disabled={pending}>
                    <span className="flex flex-col">
                      <span>{r.label}</span>
                      <span className="text-meta text-muted-foreground">{r.hint}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={openInvite}>{account.state === "active" ? "New link (resets password)" : "New link"}</DropdownMenuItem>
              {account.state === "active" && !isSelf && <DropdownMenuItem onClick={() => setConfirmOut(true)}>Sign out everywhere</DropdownMenuItem>}
              {!isSelf && (
                <DropdownMenuItem variant="destructive" onClick={() => setConfirmOff(true)}>
                  Turn off sign-in
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <Dialog open={inviting} onOpenChange={setInviting}>
        <DialogContent className="sm:max-w-md">
          {link ? (
            <LinkReady name={name} link={link} onDone={() => setInviting(false)} />
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (pending) return;
                run(acts.invite, email ? { role } : { role, email: newEmail });
              }}
            >
              <DialogHeader>
                <DialogTitle>Invite {name}</DialogTitle>
                <DialogDescription>
                  {email ? (
                    <>
                      They will sign in as {email}. You get a link to send them; it works once, for {INVITE_DAYS} days.
                      {account?.state === "active" && " Their current password stops working."}
                    </>
                  ) : (
                    `Add the email they will sign in with. You get a link to send them; it works once, for ${INVITE_DAYS} days.`
                  )}
                </DialogDescription>
              </DialogHeader>
              {!email && (
                <FormField label="Work email">
                  <Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} autoComplete="off" autoFocus />
                </FormField>
              )}
              <FormField label="Role" hint={ROLES.find((r) => r.value === role)?.hint}>
                <ChoiceSelect value={role} onValueChange={(v) => setRoleChoice(v as Role)} options={ROLES.map((r) => ({ value: r.value, label: r.label }))} />
              </FormField>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setInviting(false)}>
                  Cancel
                </Button>
                <SubmitButton missing={!email && !newEmail.trim() ? "Add their work email." : null} pending={pending} keys={null} primary={false} hintClassName="self-center sm:order-first sm:mr-auto">
                  Make link
                </SubmitButton>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={nextRole !== null} onOpenChange={(o) => !o && setNextRole(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Make {name} {nextRole ? (nextRole === "super_admin" ? "a super admin" : `a ${labelOf(nextRole).toLowerCase()}`) : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {account ? `They are ${account.role === "super_admin" ? "a super admin" : `a ${labelOf(account.role).toLowerCase()}`} now. ` : ""}
              {nextRole ? `${ROLES.find((r) => r.value === nextRole)?.hint}. ` : ""}It applies on their next page.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the role</AlertDialogCancel>
            <Button pending={pending} onClick={() => nextRole && run(acts.setRole, { role: nextRole }, () => setNextRole(null))}>
              Change role
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* D-255: this ends their sessions in every browser, so it is asked first, like Turn off. */}
      <AlertDialog open={confirmOut} onOpenChange={setConfirmOut}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign {name} out everywhere?</AlertDialogTitle>
            <AlertDialogDescription>They are signed out in every browser they have used. They can sign in again with their password.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them signed in</AlertDialogCancel>
            <Button pending={pending} onClick={() => run(acts.signOutEverywhere, {}, () => setConfirmOut(false))}>
              Sign out everywhere
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off sign-in for {name}?</AlertDialogTitle>
            <AlertDialogDescription>They are signed out everywhere and cannot sign in again until someone invites them. Everything they did stays under their name.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it on</AlertDialogCancel>
            <Button variant="destructive" pending={pending} onClick={() => run(acts.turnOff, {}, () => setConfirmOff(false))}>
              Turn off
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function LinkReady({ name, link, onDone }: { name: string; link: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(link).then(
      () => setCopied(true),
      () => toast.error("Could not copy. Select the link and copy it by hand."),
    );
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Send this link to {name}</DialogTitle>
        <DialogDescription>It is shown only now. It lets them set a password once, within {INVITE_DAYS} days. Send it by Teams or email yourself.</DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-2">
        <Input readOnly value={link} aria-label="Sign-in link" onFocus={(e) => e.currentTarget.select()} className="font-mono text-meta" />
        <Button type="button" variant="outline" onClick={copy} aria-label="Copy link">
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    </div>
  );
}
