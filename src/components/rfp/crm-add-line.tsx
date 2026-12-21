"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { choiceClass, HELP, LEGEND, RADIO } from "@/components/tsi/human-act";
import type { CrmPick } from "@/lib/crm/adapter";
import type { CrmCreateInput, CrmCreatePreview, Result } from "@/lib/crm/create";
import { FormError } from "@/components/tsi/form-error";
import { focusMissing } from "@/components/tsi/submit-button";
import { sameEmail } from "@/lib/people/email";

type Preview = (rfp_id: string) => Promise<Result<CrmCreatePreview>>;
type Contacts = (account_id: string) => Promise<Result<CrmPick[]>>;
type Create = (input: Omit<CrmCreateInput, "actor_id">) => Promise<Result<{ record_id: string; made: string[]; existing: boolean }>>;

const NEW = "__new";

function splitName(name: string | null): { first: string; last: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { first: "", last: parts[0] ?? "" };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/**
 * D-180. An RFP converted from Intake with no CRM record: a line under the header says so, and
 * Add to the CRM shows exactly what the record will hold before anything is sent. The person
 * picks the account and contact the CRM's layout requires, or has the app add them.
 */
export function CrmAddLine({ rfpId, canAdd, preview, contacts, create }: { rfpId: string; canAdd: boolean; preview: Preview; contacts: Contacts; create: Create }) {
  const [open, setOpen] = useState(false);
  return (
    <div id="crm-add" role="region" aria-label="Not in the CRM" className="flex scroll-mt-4 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface-subtle px-4 py-2 text-table @xl:px-rfp">
      <p className="min-w-0 flex-1 text-pretty">
        <span className="font-semibold">Not in the CRM yet.</span> <span className="text-muted-foreground">It came in through Intake, so the CRM has no record of it.</span>
      </p>
      {canAdd && (
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => setOpen(true)}>
          Add to the CRM
        </Button>
      )}
      {open && <CrmAddDialog rfpId={rfpId} onClose={() => setOpen(false)} preview={preview} contacts={contacts} create={create} />}
    </div>
  );
}

function CrmAddDialog({ rfpId, onClose, preview, contacts, create }: { rfpId: string; onClose: () => void; preview: Preview; contacts: Contacts; create: Create }) {
  const router = useRouter();
  const id = useId();
  const [p, setP] = useState<CrmCreatePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [loading, setLoading] = useState(true);
  const [account, setAccount] = useState<string>("");
  const [accountName, setAccountName] = useState("");
  const [people, setPeople] = useState<CrmPick[] | null>(null);
  const [contact, setContact] = useState<string>("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [email, setEmail] = useState("");
  const [pending, start] = useTransition();

  /** Picks an account and reads its contacts; a new account has none yet. */
  const pickAccount = (next: string, v: CrmCreatePreview | null = p) => {
    setAccount(next);
    setPeople(null);
    setContact(next === NEW ? NEW : "");
    if (!next || next === NEW) return;
    void contacts(next).then((r) => {
      const list = r.ok ? r.value : [];
      setPeople(list);
      const sender = v?.sender.email && list.find((c) => sameEmail(c.detail, v.sender.email));
      setContact(sender ? sender.id : list.length ? "" : NEW);
    });
  };

  const show = (r: Result<CrmCreatePreview>) => {
    setLoading(false);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    const v = r.value;
    setP(v);
    setAccountName(v.new_account);
    const n = splitName(v.sender.name);
    setFirst(n.first);
    setLast(n.last);
    setEmail(v.sender.email ?? "");
    pickAccount(v.accounts.length === 1 ? v.accounts[0].id : v.accounts.length ? "" : NEW, v);
  };
  const load = () => {
    setLoading(true);
    setError(null);
    void preview(rfpId).then(show);
  };
  // Reads the preview again only when the RFP changes, not when the page hands down a new action.
  const firstPreview = useEffectEvent((id: string) => void preview(id).then(show));
  useEffect(() => firstPreview(rfpId), [rfpId]);

  const missing = !p
    ? "Wait for the CRM."
    : !account
      ? "Choose the account."
      : account === NEW && !accountName.trim()
        ? "Name the new account."
        : !contact
          ? "Choose the contact."
          : contact === NEW && !last.trim()
            ? "Give the new contact a last name."
            : null;

  const submit = () =>
    start(async () => {
      if (!p || missing) return;
      setError(null);
      const r = await create({
        rfp_id: rfpId,
        account: account === NEW ? { new: accountName } : { id: account },
        contact: contact === NEW ? { new: { first_name: first || null, last_name: last, email: email || null } } : { id: contact },
        owner_id: p.owner?.id ?? null,
        lead_id: p.lead?.id ?? null,
      });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.value.existing ? "The CRM already had this record, so the RFP is tied to it" : r.value.made.length ? `Added to the CRM, with ${r.value.made.join(" and ")}` : "Added to the CRM");
      onClose();
      router.refresh();
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="max-h-[90dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add to the CRM</DialogTitle>
          <DialogDescription className="text-table text-pretty">Nothing goes to the CRM until you press Create. After that the CRM sync keeps its status and dates current.</DialogDescription>
        </DialogHeader>

        {loading && <p className={HELP}>Looking in the CRM for the buyer and the sender…</p>}

        {p && (
          <div className="grid gap-5">
            <fieldset className="grid gap-1.5">
              <legend className={LEGEND}>Account</legend>
              {p.accounts.length === 0 && <p className={HELP}>The CRM has no account matching “{p.account_words}”.</p>}
              {p.accounts.map((a) => (
                <label key={a.id} className={choiceClass(account === a.id)}>
                  <input type="radio" name={`${id}-account`} checked={account === a.id} onChange={() => pickAccount(a.id)} className={RADIO} />
                  <span className="min-w-0">
                    {a.name}
                    {a.detail && <span className="text-muted-foreground"> · {a.detail}</span>}
                  </span>
                </label>
              ))}
              <label className={choiceClass(account === NEW)}>
                <input type="radio" name={`${id}-account`} checked={account === NEW} onChange={() => pickAccount(NEW)} className={RADIO} />
                New account
              </label>
              {account === NEW && (
                <div className="grid gap-1 pl-6">
                  <label htmlFor={`${id}-acct`} className="text-meta text-muted-foreground">
                    Account name
                  </label>
                  <Input id={`${id}-acct`} value={accountName} onChange={(e) => setAccountName(e.target.value)} />
                </div>
              )}
            </fieldset>

            {account && (
              <fieldset className="grid gap-1.5">
                <legend className={LEGEND}>Contact</legend>
                {account !== NEW && people === null && <p className={HELP}>Reading the account’s contacts…</p>}
                {people?.length === 0 && <p className={HELP}>This account has no contacts in the CRM yet.</p>}
                {people?.map((c) => (
                  <label key={c.id} className={choiceClass(contact === c.id)}>
                    <input type="radio" name={`${id}-contact`} checked={contact === c.id} onChange={() => setContact(c.id)} className={RADIO} />
                    <span className="min-w-0">
                      {c.name}
                      {c.detail && <span className="text-muted-foreground"> · {c.detail}</span>}
                    </span>
                  </label>
                ))}
                {(account === NEW || people !== null) && (
                  <label className={choiceClass(contact === NEW)}>
                    <input type="radio" name={`${id}-contact`} checked={contact === NEW} onChange={() => setContact(NEW)} className={RADIO} />
                    New contact{p.sender.name || p.sender.email ? ", from the notice’s sender" : ""}
                  </label>
                )}
                {contact === NEW && (
                  <div className="grid gap-2 pl-6 sm:grid-cols-3">
                    {(
                      [
                        ["First name", first, setFirst],
                        ["Last name", last, setLast],
                        ["Email", email, setEmail],
                      ] as const
                    ).map(([label, value, set]) => (
                      <div key={label} className="grid gap-1">
                        <label htmlFor={`${id}-${label}`} className="text-meta text-muted-foreground">
                          {label}
                        </label>
                        <Input id={`${id}-${label}`} value={value} onChange={(e) => set(e.target.value)} />
                      </div>
                    ))}
                  </div>
                )}
                {p.sender_contacts.length > 0 && account !== NEW && !people?.some((c) => p.sender_contacts.some((s) => s.id === c.id)) && (
                  <p className={HELP}>
                    The sender is a CRM contact on another account: {p.sender_contacts.map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ""}`).join(", ")}.
                  </p>
                )}
              </fieldset>
            )}

            <section aria-labelledby={`${id}-gets`} className="grid gap-1.5">
              <h3 id={`${id}-gets`} className={LEGEND}>
                What the record gets
              </h3>
              <dl className="grid grid-cols-[minmax(0,12rem)_1fr] gap-x-3 gap-y-1 rounded-md border border-border p-3 text-table max-sm:grid-cols-1 max-sm:gap-y-0">
                {[
                  ...p.fields.map((f) => [f.label, f.shown] as const),
                  ["RFP Record Owner", p.owner ? p.owner.name : "The CRM connection’s user (you are not a CRM user)"] as const,
                  ...(p.lead ? [["Proposal Lead", p.lead.name] as const] : p.lead_not_in_crm ? [["Proposal Lead", `Left empty: ${p.lead_not_in_crm} is not a CRM user`] as const] : []),
                ].map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted-foreground max-sm:mt-1.5 max-sm:first:mt-0 max-sm:text-meta">{k}</dt>
                    <dd className="min-w-0 break-words text-pretty">{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        )}

        {error && (
          <FormError>
            {error}
          </FormError>
        )}

        <DialogFooter className="items-center gap-2">
          {/* Rule 9: the button stays live; what's missing shows only once it's pressed early. */}
          {missing && p && tried && (
            <FormError inline className="mr-auto text-meta">
              {missing}
            </FormError>
          )}
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          {!p && error ? (
            <Button variant="outline" onClick={load}>
              Try again
            </Button>
          ) : (
            <Button
              pending={pending}
              onClick={(e) => {
                if (!missing) return submit();
                setTried(true);
                const dialog = e.currentTarget.closest<HTMLElement>("[role=dialog]");
                if (dialog) focusMissing(dialog);
              }}
            >
              Create in the CRM
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
