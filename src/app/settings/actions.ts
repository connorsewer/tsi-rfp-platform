"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { getTiers, setDefaultProvider, setTiers, type Tiers } from "@/lib/ai-gateway/settings";
import { loadDemoPackage, type DemoPackageName } from "@/lib/ingest/demo-load";

export interface ActionResult {
  ok: boolean;
  message: string;
}

export async function saveTiers(formData: FormData): Promise<ActionResult> {
  const db = getDb();
  const current = await getTiers(db);
  const next = { ...current } as Tiers;
  for (const tier of MODEL_TIER) {
    const provider = String(formData.get(`${tier}_provider`) ?? "");
    const model_id = String(formData.get(`${tier}_model_id`) ?? "").trim();
    if (!AI_PROVIDER.includes(provider as AiProvider)) return { ok: false, message: `Unknown provider for the ${tier} tier.` };
    if (!model_id) return { ok: false, message: `The ${tier} tier needs a model id.` };
    next[tier as ModelTier] = { provider: provider as AiProvider, model_id };
  }
  const defaultProvider = String(formData.get("default_provider") ?? "");
  if (!AI_PROVIDER.includes(defaultProvider as AiProvider)) return { ok: false, message: "Unknown default provider." };

  await setTiers(next, db);
  await setDefaultProvider(defaultProvider as AiProvider, db);
  revalidatePath("/settings");
  return { ok: true, message: "Providers and models saved." };
}

const DEMO_PACKAGES: DemoPackageName[] = ["saskatchewan", "unity", "denver"];

/** Loads the three demo packages. Takes about a minute; the button shows a spinner. */
export async function loadDemoPackages(): Promise<ActionResult> {
  const db = getDb();
  const correlation_id = `demo-load-${Date.now()}`;
  const loaded: string[] = [];
  for (const name of DEMO_PACKAGES) {
    try {
      const result = await loadDemoPackage(db, name, { correlation_id });
      loaded.push(`${name} (${result.package_item_ids.length} files)`);
    } catch (error) {
      revalidatePath("/work");
      return { ok: false, message: `Stopped at ${name}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  revalidatePath("/work");
  revalidatePath("/rfps");
  return { ok: true, message: `Loaded ${loaded.join(", ")}.` };
}
