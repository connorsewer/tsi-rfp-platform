"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { PREF_COOKIES, setPref, type Density } from "@/components/shell/prefs";
import { FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import type { CatalogModel, Tiers } from "@/lib/ai-gateway/settings";
import { loadDemoPackages, saveTiers, type ActionResult } from "./actions";

const SELECT = "h-8 w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

const TIER_NOTE: Record<string, string> = {
  fast: "Extraction and classification",
  reasoning: "Drafting, triage synthesis, verification",
};

const OTHER = "__other__";
const usd = (n: number) => `$${n.toFixed(2)}`;
const perMillion = (m: CatalogModel) => `${usd(m.input_per_million_usd)} in, ${usd(m.output_per_million_usd)} out per 1M tokens`;

function FormError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-[13px] text-gov-contradicts">
      {children}
    </p>
  );
}

export function ModelForm({
  tiers,
  defaults,
  catalog,
}: {
  tiers: Tiers;
  defaults: Record<AiProvider, Record<ModelTier, string>>;
  catalog: Record<AiProvider, CatalogModel[]>;
}) {
  const [error, setError] = useState<string | null>(null);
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
    setError(null);
    start(async () => {
      const next = await saveTiers(formData);
      if (!next.ok) {
        setError(next.message);
        return;
      }
      toast("Models saved.");
      router.refresh();
    });
  }

  return (
    <form id="models-form" onSubmit={onSubmit} onKeyDown={submitOnModEnter} className="flex flex-col gap-4">
      {MODEL_TIER.map((tier) => {
        const options = catalog[providers[tier]];
        const showTyped = typed[tier] || options.length === 0;
        const picked = options.find((m) => m.model_id === models[tier]);
        const isDefault = models[tier] === defaults[providers[tier]][tier];
        return (
          <fieldset key={tier} className="grid gap-x-3 gap-y-1.5 @md:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1.4fr)]">
            <legend className="sr-only">{label(tier)} tier</legend>
            <div className="flex flex-col pt-1.5">
              <span className={FIELD_LABEL}>{label(tier)} tier</span>
              <span className={HELP}>{TIER_NOTE[tier]}</span>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${tier}_provider`} className="text-xs text-muted-foreground">
                Provider
              </label>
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
                  <option key={p} value={p}>
                    {label(p)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={showTyped ? `${tier}_model_id` : `${tier}_model_pick`} className="text-xs text-muted-foreground">
                Model
              </label>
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
                    <option key={m.model_id} value={m.model_id}>
                      {m.label}
                    </option>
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
                  placeholder={defaults[providers[tier]][tier] || (providers[tier] === "azure" ? "Deployment name" : "Model id")}
                  className="h-8 font-mono text-[13px]"
                  autoComplete="off"
                />
              ) : (
                <input type="hidden" name={`${tier}_model_id`} value={models[tier]} />
              )}
              <p id={`${tier}_model_price`} className={HELP}>
                {picked && !typed[tier] ? (
                  <>
                    <span className="font-mono">{picked.model_id}</span> · {perMillion(picked)}
                  </>
                ) : (
                  "Not in the price list. The gateway refuses a model it can't price."
                )}
                {isDefault && " · Using default"}
              </p>
            </div>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          Save models
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
        {error && <FormError>{error}</FormError>}
      </div>
    </form>
  );
}

export function DemoDataForm({ packages }: { packages: string[] }) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px]">{packages.join(", ")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          aria-busy={pending}
          aria-describedby="demo-load-status"
          onClick={() => {
            setResult(null);
            start(async () => {
              const next = await loadDemoPackages();
              setResult(next);
              if (next.ok) toast(next.message);
              router.refresh();
            });
          }}
        >
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          {pending ? "Loading packages" : "Load demo packages"}
        </Button>
        <p id="demo-load-status" role="status" aria-live="polite" className="text-[13px]">
          {pending ? (
            <span className="text-muted-foreground">Reading the three packages. This takes about a minute.</span>
          ) : result && !result.ok ? (
            <span className="text-gov-contradicts">{result.message}</span>
          ) : result ? (
            <span className="text-muted-foreground">{result.message}</span>
          ) : null}
        </p>
      </div>
    </div>
  );
}

const DENSITY: Array<{ value: Density; label: string }> = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];

function applyDensity(next: Density) {
  setPref(PREF_COOKIES.density, next);
  document.documentElement.dataset.density = next;
  window.dispatchEvent(new CustomEvent("tsi:density", { detail: next }));
}

/**
 * settings.md Display. Density is the same preference as ⌘⇧D and the rail footer toggle: a
 * cookie plus `data-density`, with an event so the shell's own state follows.
 */
export function DisplayForm() {
  const [density, setDensity] = useState<Density>("comfortable");

  useEffect(() => {
    const read = () => setDensity(document.documentElement.dataset.density === "compact" ? "compact" : "comfortable");
    read();
    // ⌘⇧D toggles it elsewhere; follow along.
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-density"] });
    return () => observer.disconnect();
  }, []);


  return (
    <div className="flex flex-col gap-4">
      <fieldset>
        <legend className={LEGEND}>
          Density <KbdHint className="ml-1">⌘⇧D</KbdHint>
        </legend>
        <div className="grid max-w-md gap-1.5 sm:grid-cols-2">
          {DENSITY.map((d) => (
            <label key={d.value} className={choiceClass(density === d.value)}>
              <input type="radio" name="density" value={d.value} checked={density === d.value} onChange={() => applyDensity(d.value)} className={RADIO} />
              {d.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className={LEGEND}>Theme</legend>
        <div className="grid max-w-md gap-1.5 sm:grid-cols-3">
          <label className={choiceClass(true)}>
            <input type="radio" name="theme" value="light" checked readOnly className={RADIO} />
            Light
          </label>
          {["Dark", "System"].map((t) => (
            <label key={t} className="flex h-8 cursor-not-allowed items-center gap-2 rounded-sm border border-border px-2 text-[13px] text-muted-foreground">
              <input type="radio" name="theme" value={t.toLowerCase()} disabled className={RADIO} />
              {t}
            </label>
          ))}
        </div>
        <p className={`${HELP} mt-1.5`}>Dark and System arrive with the dark theme review of every page.</p>
      </fieldset>
    </div>
  );
}
