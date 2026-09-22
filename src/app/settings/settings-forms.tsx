"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { label } from "@/components/rfp/labels";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import type { CatalogModel, Tiers } from "@/lib/ai-gateway/settings";
import { loadDemoPackages, saveTiers, type ActionResult } from "./actions";

const SELECT =
  "h-9 rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

const TIER_NOTE: Record<string, string> = {
  fast: "Extraction and classification.",
  reasoning: "Drafting, triage synthesis, verification.",
};

const OTHER = "__other__";
const usd = (n: number) => `$${n.toFixed(2)}`;
const perMillion = (m: CatalogModel) => `${usd(m.input_per_million_usd)} in / ${usd(m.output_per_million_usd)} out per 1M tokens`;

export function ModelForm({
  tiers,
  defaults,
  catalog,
}: {
  tiers: Tiers;
  defaults: Record<AiProvider, Record<ModelTier, string>>;
  catalog: Record<AiProvider, CatalogModel[]>;
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [providers, setProviders] = useState<Record<ModelTier, AiProvider>>({ fast: tiers.fast.provider, reasoning: tiers.reasoning.provider });
  const [models, setModels] = useState<Record<ModelTier, string>>({ fast: tiers.fast.model_id, reasoning: tiers.reasoning.model_id });
  // A saved model that isn't in the catalog opens in the typed field.
  const [typed, setTyped] = useState<Record<ModelTier, boolean>>({
    fast: !catalog[tiers.fast.provider].some((m) => m.model_id === tiers.fast.model_id),
    reasoning: !catalog[tiers.reasoning.provider].some((m) => m.model_id === tiers.reasoning.model_id),
  });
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
      {MODEL_TIER.map((tier) => {
        const options = catalog[providers[tier]];
        const showTyped = typed[tier] || options.length === 0;
        const picked = options.find((m) => m.model_id === models[tier]);
        return (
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
                value={providers[tier]}
                className={SELECT}
                onChange={(e) => {
                  const provider = e.target.value as AiProvider;
                  setProviders((p) => ({ ...p, [tier]: provider }));
                  setModels((m) => ({ ...m, [tier]: defaults[provider][tier] }));
                  setTyped((t) => ({ ...t, [tier]: false }));
                }}
              >
                {AI_PROVIDER.map((p) => (
                  <option key={p} value={p}>{label(p)}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={showTyped ? `${tier}_model_id` : `${tier}_model_pick`}>Model</Label>
              {options.length > 0 && (
                <select
                  id={`${tier}_model_pick`}
                  value={typed[tier] ? OTHER : models[tier]}
                  className={SELECT}
                  aria-describedby={`${tier}_model_price`}
                  onChange={(e) => {
                    const value = e.target.value;
                    setTyped((t) => ({ ...t, [tier]: value === OTHER }));
                    if (value !== OTHER) setModels((m) => ({ ...m, [tier]: value }));
                  }}
                >
                  {options.map((m) => (
                    <option key={m.model_id} value={m.model_id}>{m.label}</option>
                  ))}
                  <option value={OTHER}>Other model id…</option>
                </select>
              )}
              {showTyped ? (
                <Input
                  id={`${tier}_model_id`}
                  name={`${tier}_model_id`}
                  value={models[tier]}
                  onChange={(e) => setModels((m) => ({ ...m, [tier]: e.target.value }))}
                  placeholder={providers[tier] === "azure" ? "Deployment name" : "Model id"}
                  autoComplete="off"
                />
              ) : (
                <input type="hidden" name={`${tier}_model_id`} value={models[tier]} />
              )}
              <p id={`${tier}_model_price`} className="text-xs text-muted-foreground">
                {picked && !typed[tier] ? `${picked.model_id} · ${perMillion(picked)}` : "Not in the price list. The gateway refuses a model it can't price."}
              </p>
            </div>
          </fieldset>
        );
      })}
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
