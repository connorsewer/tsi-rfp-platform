"use client";

import type { ComponentProps } from "react";
import { DecisionForm } from "@/components/decide/decision-form";
import { Quiet } from "@/components/decide/section";
import { GateForm } from "@/components/extract/gate-form";
import type { CardPersonField, CardView } from "@/lib/actions/cards";
import { TrustCardForm, type TrustDrawn } from "./trust-card-form";

export type FormPressed = { ok: boolean; message: string };

/** "One decision has one form": an always-human card draws its act's page form, empty and with nothing preselected. Its
 * submit is the card's press, with only the person's own fields. Ask never fills it. */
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
  disabled: boolean;
  press: (edits: Record<string, unknown>) => Promise<FormPressed>;
}) {
  const submit = (_rfp: string, fd: FormData) => press(editsFromForm(fd, person));
  const rfpId = form.rfp_id ?? "";
  return (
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

function PursueCardForm({ waits, ...props }: ComponentProps<typeof DecisionForm> & { waits?: string }) {
  return (
    <div className="flex flex-col gap-3">
      {waits && <Quiet>{waits}</Quiet>}
      <DecisionForm {...props} formId={null} />
    </div>
  );
}

type PursueProps = Omit<ComponentProps<typeof DecisionForm>, "rfpId" | "actorId" | "actorName" | "submit" | "formId">;
type GateProps = Omit<ComponentProps<typeof GateForm>, "rfpId" | "actorId" | "actorName" | "record" | "keys" | "onRecorded" | "hold" | "initial">;

/** A field left empty isn't sent, so the press says which it needs; the form's context (which record) never is. */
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

function pick(input: Record<string, unknown>, person: readonly CardPersonField[]): Record<string, unknown> {
  const edits: Record<string, unknown> = {};
  for (const f of person) {
    const v = input[f.name];
    if (v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length)) continue;
    edits[f.name] = typeof v === "string" ? v.trim() : v;
  }
  return edits;
}
