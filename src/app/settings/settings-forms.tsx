"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { label } from "@/components/rfp/labels";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import type { Tiers } from "@/lib/ai-gateway/settings";
import { loadDemoPackages, saveTiers, type ActionResult } from "./actions";

const SELECT =
  "h-9 rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

const TIER_NOTE: Record<string, string> = {
  fast: "Extraction and classification.",
  reasoning: "Drafting, triage synthesis, verification.",
};

export function ModelForm({ tiers, defaults }: { tiers: Tiers; defaults: Record<AiProvider, Record<ModelTier, string>> }) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [models, setModels] = useState<Record<ModelTier, string>>({ fast: tiers.fast.model_id, reasoning: tiers.reasoning.model_id });
  const [pending, start] = useTransition();
  const router = useRouter();

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    start(async () => {
      const next = await saveTiers(formData);
      setResult(next);
      if (next.ok) router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-5">
      {MODEL_TIER.map((tier) => (
        <fieldset key={tier} className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">
            {label(tier)} tier
            <span className="ml-2 font-medium text-muted-foreground">{TIER_NOTE[tier]}</span>
          </legend>
          <div className="grid gap-1.5">
            <Label htmlFor={`${tier}_provider`}>Provider</Label>
            <select
              id={`${tier}_provider`}
              name={`${tier}_provider`}
              defaultValue={tiers[tier].provider}
              className={SELECT}
              onChange={(e) => setModels((m) => ({ ...m, [tier]: defaults[e.target.value as AiProvider][tier] }))}
            >
              {AI_PROVIDER.map((p) => (
                <option key={p} value={p}>{label(p)}</option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${tier}_model_id`}>Model id</Label>
            <Input
              id={`${tier}_model_id`}
              name={`${tier}_model_id`}
              value={models[tier]}
              onChange={(e) => setModels((m) => ({ ...m, [tier]: e.target.value }))}
              autoComplete="off"
            />
          </div>
        </fieldset>
      ))}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Save models"}
        </Button>
        {result && (
          <p role="status" className={`text-sm font-semibold ${result.ok ? "text-gov-green" : "text-gov-red"}`}>
            {result.message}
          </p>
        )}
      </div>
    </form>
  );
}

export function DemoDataForm() {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  function onClick() {
    setResult(null);
    start(async () => {
      const next = await loadDemoPackages();
      setResult(next);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" onClick={onClick} disabled={pending} aria-busy={pending} aria-describedby="demo-load-status">
        {pending ? "Loading packages…" : "Load demo packages"}
      </Button>
      <p id="demo-load-status" role="status" aria-live="polite" className="text-sm">
        {pending ? (
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <span
              aria-hidden
              className="size-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground motion-reduce:animate-none"
            />
            Reading the three packages. This takes about a minute.
          </span>
        ) : result ? (
          <span className={`font-semibold ${result.ok ? "text-gov-green" : "text-gov-red"}`}>{result.message}</span>
        ) : (
          <span className="text-muted-foreground">Saskatchewan, Unity Health, and Denver Health.</span>
        )}
      </p>
    </div>
  );
}
