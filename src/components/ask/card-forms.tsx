"use client";

import type { ComponentProps } from "react";
import { DecisionForm } from "@/components/decide/decision-form";
import { Quiet } from "@/components/decide/section";
import { GateForm } from "@/components/extract/gate-form";
import type { CardPersonField, CardView } from "@/lib/actions/cards";
import { TrustCardForm, type TrustDrawn } from "./trust-card-form";

/** What a page form's submit gets back from the card's press: the line the form toasts, or the refusal it shows under its button. */
export type FormPressed = { ok: boolean; message: string };

/**
 * WO-ask step 3 (2b), "one decision has one form": an always-human card whose act has a page form draws that form, with the
 * props its page gives it (drawn from the preview as things stand), empty and with nothing preselected, its own "Records as"
 * and its own act-named button. Its submit is the card's press: the page's fields as the person filled them, the person's own
 * fields only, since the card holds which record. Ask never fills it.
 */
export function CardForm({
  form,
  person,
  recordsAs,
  disabled,
  press,
}: {
  form: NonNullable<CardView["form"]>;
  person: readonly CardPersonField[];
  recordsAs: string;
  /** A turn is running, so a press can't cross one. */
  disabled: boolean;
  press: (edits: Record<string, unknown>) => Promise<FormPressed>;
}) {
  const submit = (_rfp: string, fd: FormData) => press(editsFromForm(fd, person));
  const rfpId = form.rfp_id ?? "";
  return (
    // A turn running holds the form as the card's own button is held: nothing presses through it.
    <fieldset disabled={disabled} className="min-w-0">
      {form.kind === "pursue" ? (
        <PursueCardForm {...(form.props as unknown as PursueProps & { waits?: string })} rfpId={rfpId} actorId={form.actor_id} actorName={recordsAs} submit={submit} />
      ) : form.kind === "gate" ? (
        <GateForm {...(form.props as unknown as GateProps)} rfpId={rfpId} actorId={form.actor_id} actorName={recordsAs} record={submit} />
      ) : (
        <TrustCardForm {...(form.props as unknown as TrustDrawn)} recordsAs={recordsAs} press={(input) => press(pick(input, person))} />
      )}
    </fieldset>
  );
}

/** The decision page's form, with the note the page puts above it when a pursue waits on the Triage checks. */
function PursueCardForm({ waits, ...props }: ComponentProps<typeof DecisionForm> & { waits?: string }) {
  return (
    <div className="flex flex-col gap-3">
      {waits && <Quiet>{waits}</Quiet>}
      <DecisionForm {...props} formId={null} />
    </div>
  );
}

/** The decision page's props for its form, less what the card supplies: the record, who it records as, and the submit. */
type PursueProps = Omit<ComponentProps<typeof DecisionForm>, "rfpId" | "actorId" | "actorName" | "submit" | "formId">;
/** The gate sheet's, the same way. */
type GateProps = Omit<ComponentProps<typeof GateForm>, "rfpId" | "actorId" | "actorName" | "record" | "keys" | "onRecorded" | "hold" | "initial">;

/**
 * The person's fields from a page form's FormData, each by its kind as the page's server action reads it: a pick or words as
 * text, one item per line as a list, several picks as all their values, a box as ticked or not, a number as a number. A field
 * the person left empty isn't sent, so the press says which one it needs; the form's context (which record) never is.
 */
export function editsFromForm(fd: FormData, person: readonly CardPersonField[]): Record<string, unknown> {
  const edits: Record<string, unknown> = {};
  for (const f of person) {
    if (f.kind === "picks") {
      const all = fd.getAll(f.name).map(String).filter(Boolean);
      if (all.length) edits[f.name] = all;
      continue;
    }
    const raw = fd.get(f.name);
    if (raw === null) continue;
    const text = String(raw).trim();
    if (!text) continue;
    if (f.kind === "lines") {
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length) edits[f.name] = lines;
    } else if (f.kind === "check") {
      if (text === "on" || text === "true") edits[f.name] = true;
    } else if (f.kind === "number") {
      const n = Number(text);
      if (Number.isFinite(n)) edits[f.name] = n;
    } else edits[f.name] = text;
  }
  return edits;
}

/** A form's input with only the person's own fields, dropping what the card already holds and anything left empty. */
function pick(input: Record<string, unknown>, person: readonly CardPersonField[]): Record<string, unknown> {
  const edits: Record<string, unknown> = {};
  for (const f of person) {
    const v = input[f.name];
    if (v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length)) continue;
    edits[f.name] = typeof v === "string" ? v.trim() : v;
  }
  return edits;
}
