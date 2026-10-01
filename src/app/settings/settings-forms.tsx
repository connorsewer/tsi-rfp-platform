"use client";

import { usd } from "@/lib/format/money";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { PREF_COOKIES, setPref, type Density } from "@/components/shell/prefs";
import { submitOnModEnter } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Segmented } from "@/components/tsi/sub-nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import type { CatalogModel, Tiers } from "@/lib/ai-gateway/settings";
import { withAdmin } from "@/components/shell/admin-prompt";
import { loadDemoPackages, saveTiers, type ActionResult } from "./actions";
import { saveMyZoneAction, saveTeamZoneAction } from "./zone-actions";
import { ZONE_CHOICES, zoneLabel } from "@/lib/time/zone";

const TIER_NOTE: Record<string, string> = {
  fast: "Extraction and classification",
  reasoning: "Drafting, triage synthesis, verification",
};

const OTHER = "__other__";
const perMillion = (m: CatalogModel) => `${usd(m.input_per_million_usd)} in, ${usd(m.output_per_million_usd)} out per 1M tokens`;

function FormError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-table text-gov-contradicts">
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
  // Audit SH-24: Save shows only once a provider or model differs from what is saved.
  const dirty = MODEL_TIER.some((t) => providers[t] !== tiers[t].provider || models[t] !== tiers[t].model_id);

  function reset() {
    setProviders({ fast: tiers.fast.provider, reasoning: tiers.reasoning.provider });
    setModels({ fast: tiers.fast.model_id, reasoning: tiers.reasoning.model_id });
    setTyped({
      fast: !catalog[tiers.fast.provider].some((m) => m.model_id === tiers.fast.model_id),
      reasoning: !catalog[tiers.reasoning.provider].some((m) => m.model_id === tiers.reasoning.model_id),
    });
    setError(null);
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty) return;
    const formData = new FormData(event.currentTarget);
    setError(null);
    start(async () => {
      const next = await withAdmin(saveTiers)(formData);
      if (!next.ok) {
        setError(next.message);
        return;
      }
      toast("Models saved.");
      router.refresh();
    });
  }

  return (
    <form id="models-form" onSubmit={onSubmit} onKeyDown={submitOnModEnter} className="flex flex-col gap-6">
      {MODEL_TIER.map((tier) => {
        const options = catalog[providers[tier]];
        const showTyped = typed[tier] || options.length === 0;
        const picked = options.find((m) => m.model_id === models[tier]);
        const isDefault = models[tier] === defaults[providers[tier]][tier];
        return (
          <fieldset key={tier} className="flex flex-col gap-2">
            <legend className="mb-2 flex flex-wrap items-baseline gap-x-2 text-table">
              <span className="font-semibold">{label(tier)} tier</span>
              <span className="text-meta text-muted-foreground">{TIER_NOTE[tier]}</span>
            </legend>
            <div className="grid gap-2 @xl:grid-cols-[11rem_minmax(0,1fr)]">
              <Select
                name={`${tier}_provider`}
                value={providers[tier]}
                items={AI_PROVIDER.map((p) => ({ value: p, label: label(p) }))}
                onValueChange={(value) => {
                  if (!value) return;
                  const provider = value as AiProvider;
                  setProviders((p) => ({ ...p, [tier]: provider }));
                  setModels((m) => ({ ...m, [tier]: defaults[provider][tier] }));
                  setTyped((t) => ({ ...t, [tier]: false }));
                }}
              >
                <SelectTrigger id={`${tier}_provider`} aria-label={`${label(tier)} tier provider`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AI_PROVIDER.map((p) => (
                    <SelectItem key={p} value={p}>
                      {label(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {options.length > 0 && (
                <Select
                  value={typed[tier] ? OTHER : models[tier]}
                  items={[...options.map((m) => ({ value: m.model_id, label: m.label })), { value: OTHER, label: "Other model id…" }]}
                  onValueChange={(value) => {
                    if (!value) return;
                    setTyped((t) => ({ ...t, [tier]: value === OTHER }));
                    if (value !== OTHER) setModels((m) => ({ ...m, [tier]: value }));
                  }}
                >
                  <SelectTrigger id={`${tier}_model_pick`} aria-label={`${label(tier)} tier model`} aria-describedby={`${tier}_model_price`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {options.map((m) => (
                      <SelectItem key={m.model_id} value={m.model_id}>
                        {m.label}
                      </SelectItem>
                    ))}
                    <SelectItem value={OTHER}>Other model id…</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>
            {showTyped ? (
              <Input
                id={`${tier}_model_id`}
                name={`${tier}_model_id`}
                aria-label={`${label(tier)} tier model id`}
                value={models[tier]}
                onChange={(e) => setModels((m) => ({ ...m, [tier]: e.target.value }))}
                placeholder={defaults[providers[tier]][tier] || (providers[tier] === "azure" ? "Deployment name" : "Model id")}
                className="font-mono"
                autoComplete="off"
              />
            ) : (
              <input type="hidden" name={`${tier}_model_id`} value={models[tier]} />
            )}
            <p id={`${tier}_model_price`} className="text-meta text-pretty text-muted-foreground">
              {picked && !typed[tier] ? (
                <>
                  <span className="font-mono">{picked.model_id}</span> · {perMillion(picked)}
                </>
              ) : (
                "Not in the price list. The gateway refuses a model it can't price."
              )}
              {isDefault && " · Default"}
            </p>
          </fieldset>
        );
      })}
      {(dirty || error) && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!dirty} pending={pending}>
            Save models
            <KbdHint onDark>⌘↵</KbdHint>
          </Button>
          <Button type="button" variant="ghost" disabled={pending} onClick={reset}>
            Discard
          </Button>
          {error && <FormError>{error}</FormError>}
        </div>
      )}
    </form>
  );
}

export function DemoDataForm({ packages }: { packages: string[] }) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-col gap-2">
      <p className="text-table">{packages.join(", ")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          pending={pending}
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
          Load demo packages
        </Button>
        <p id="demo-load-status" role="status" aria-live="polite" className="text-table">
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
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-table">
        Row density
      </span>
      <Segmented label="Row density" options={DENSITY} value={density} onValueChange={applyDensity} />
      <KbdHint>⌘⇧D</KbdHint>
    </div>
  );
}

/**
 * D-164. Time zones: the person's own (any role, for them alone) and, for a super admin, the
 * team's. Each saves when picked, like Row density.
 */
export function ZoneForm({ mine, team, canSetTeam }: { mine: string | null; team: string; canSetTeam: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const teamLabel = zoneLabel(team);
  const save = (act: (zone: string) => Promise<ActionResult>, zone: string) =>
    start(async () => {
      const r = await act(zone);
      toast(r.message);
      if (r.ok) router.refresh();
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="my_zone" className="text-table">
          Your time zone
        </label>
        <Select
          name="my_zone"
          value={mine ?? "team"}
          disabled={pending}
          items={[{ value: "team", label: `The team's (${teamLabel})` }, ...ZONE_CHOICES.map((c) => ({ value: c.zone, label: c.label }))]}
          onValueChange={(v) => v && v !== (mine ?? "team") && save(saveMyZoneAction, v)}
        >
          <SelectTrigger id="my_zone" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="team">The team&rsquo;s ({teamLabel})</SelectItem>
            {ZONE_CHOICES.map((c) => (
              <SelectItem key={c.zone} value={c.zone}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="team_zone" className="text-table">
          The team&rsquo;s time zone
          <span className="block text-meta text-muted-foreground">For anyone who hasn&rsquo;t picked their own, and when &ldquo;today&rdquo; turns over.</span>
        </label>
        {canSetTeam ? (
          <Select
            name="team_zone"
            value={team}
            disabled={pending}
            items={ZONE_CHOICES.map((c) => ({ value: c.zone, label: c.label }))}
            onValueChange={(v) => v && v !== team && save(withAdmin(saveTeamZoneAction), v)}
          >
            <SelectTrigger id="team_zone" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ZONE_CHOICES.map((c) => (
                <SelectItem key={c.zone} value={c.zone}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-table text-muted-foreground">{teamLabel}. A super admin changes it.</span>
        )}
      </div>
    </div>
  );
}
