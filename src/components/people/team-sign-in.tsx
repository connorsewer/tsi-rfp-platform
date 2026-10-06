"use client";

import { UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LinkReady, ROLES, SignInCell, type AccountView, type SignInActs } from "./sign-in-cell";

/**
 * D-166. Settings › Team › Sign-in, for super admins: everyone who has an account, with the same
 * menu as People's Sign-in column (role, new link, sign out everywhere, turn off), and one way
 * in for someone new. People keeps its column; this is the list an admin looks for first.
 */
export interface TeamRow {
  personId: string;
  name: string;
  email: string | null;
  account: AccountView;
  /** "Last signed in Oct 5", "Never signed in", worked out in the viewer's zone on the server. */
  seen: string;
}
export interface Rosterable {
  id: string;
  name: string;
  email: string | null;
}

const ROW = "flex min-h-(--row-h) items-center justify-between gap-3 border-b border-border py-1.5 text-table";

export function TeamSignIn({ rows, roster, selfId, acts }: { rows: TeamRow[]; roster: Rosterable[]; selfId: string; acts: SignInActs }) {
  return (
    <div className="flex flex-col gap-3">
      <ul>
        {rows.map((r) => (
          <li key={r.personId} className={ROW}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{r.name}</span>
              <span className="truncate text-meta text-muted-foreground">
                {r.email ?? "No email"} · {r.seen}
              </span>
            </span>
            {/* A set width, as in People's column: the menu's label truncates against it, not against itself. */}
            <span className="w-44 max-w-[45%] shrink-0 text-right">
              <SignInCell personId={r.personId} name={r.name} email={r.email} account={r.account} isSelf={r.personId === selfId} acts={acts} />
            </span>
          </li>
        ))}
      </ul>
      <div>
        <InviteSomeone roster={roster} invite={acts.invite} />
      </div>
    </div>
  );
}

const NEW = "__new__";

function InviteSomeone({ roster, invite }: { roster: Rosterable[]; invite: SignInActs["invite"] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [who, setWho] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("writer");
  const [link, setLink] = useState<string | null>(null);

  const picked = roster.find((p) => p.id === who) ?? null;
  const isNew = who === NEW || roster.length === 0;
  const needsEmail = isNew || (picked !== null && !picked.email);
  const shown = isNew ? name.trim() || "them" : (picked?.name ?? "them");
  const missing = !isNew && !picked ? "Choose who to invite." : isNew && !name.trim() ? "Give their name." : needsEmail && !email.trim() ? "Add their work email." : null;

  const reset = () => {
    setWho(roster.length === 0 ? NEW : "");
    setName("");
    setEmail("");
    setRole("writer");
    setLink(null);
    setOpen(true);
  };

  const submit = () =>
    start(async () => {
      const fd = new FormData();
      fd.set("role", role);
      if (isNew) fd.set("name", name);
      else fd.set("person_id", who);
      if (needsEmail) fd.set("email", email);
      const r = await invite(fd);
      if (!r.ok) return void toast.error(r.message);
      if (r.link) setLink(r.link);
      router.refresh();
    });

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={reset}>
        <UserPlus aria-hidden />
        Invite someone
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          {link ? (
            <LinkReady name={shown} link={link} onDone={() => setOpen(false)} />
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (pending || missing) return;
                submit();
              }}
            >
              <DialogHeader>
                <DialogTitle>Invite someone</DialogTitle>
                <DialogDescription>You get a link to send them; it works once, for 7 days. Nothing is emailed.</DialogDescription>
              </DialogHeader>
              {roster.length > 0 && (
                <FormField label="Who">
                  <ChoiceSelect
                    value={who}
                    onValueChange={setWho}
                    placeholder="Choose a person"
                    options={[...roster.map((p) => ({ value: p.id, label: p.name })), { value: NEW, label: "Someone not on People yet" }]}
                  />
                </FormField>
              )}
              {isNew && (
                <FormField label="Name">
                  <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
                </FormField>
              )}
              {needsEmail && (
                <FormField label="Work email" hint="It's what they sign in with.">
                  <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
                </FormField>
              )}
              <FormField label="Role" hint={ROLES.find((r) => r.value === role)?.hint}>
                <ChoiceSelect value={role} onValueChange={setRole} options={ROLES.map((r) => ({ value: r.value, label: r.label }))} />
              </FormField>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton missing={missing} pending={pending} keys={null} primary={false} hintClassName="self-center sm:order-first sm:mr-auto">
                  Make link
                </SubmitButton>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
