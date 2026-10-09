"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { getTiers, modelMismatch, recordTierChange, setTiers, type Tiers } from "@/lib/ai-gateway/settings";
import { loadDemoPackage, type DemoPackageName } from "@/lib/ingest/demo-load";
import { isDemoMode } from "@/lib/shell/demo";
import { operator, writer } from "@/lib/shell/me";

export interface ActionResult {
  ok: boolean;
  message: string;
  /** Refused for want of the admin password (D-075); withAdmin asks for it and tries again. */
  admin?: true;
}

/** G-08: which model runs is the platform's, so the operator's. */
export async function saveTiers(formData: FormData): Promise<ActionResult> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const db = getDb();
  const current = await getTiers(db);
  const next = { ...current } as Tiers;
  for (const tier of MODEL_TIER) {
    const provider = String(formData.get(`${tier}_provider`) ?? "");
    const model_id = String(formData.get(`${tier}_model_id`) ?? "").trim();
    if (!AI_PROVIDER.includes(provider as AiProvider)) return { ok: false, message: `Unknown provider for the ${tier} tier.` };
    if (!model_id) return { ok: false, message: `The ${tier} tier needs a model id.` };
    const mismatch = modelMismatch(provider as AiProvider, model_id, tier as ModelTier);
    if (mismatch) return { ok: false, message: `Not saved. The ${tier} tier: ${mismatch}` };
    next[tier as ModelTier] = { provider: provider as AiProvider, model_id };
  }

  await setTiers(next, db);
  // Settings are written through writeSetting, which is async, so the event follows the save rather than sharing a transaction with it.
  recordTierChange(db, current, next, gate.me.actorId);
  revalidatePath("/settings", "layout");
  return { ok: true, message: "Models saved." };
}

const DEMO_PACKAGES: DemoPackageName[] = ["saskatchewan", "unity", "denver"];

/** Loads the three demo packages. Takes about a minute; the button shows a spinner. */
export async function loadDemoPackages(): Promise<ActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  if (!isDemoMode()) return { ok: false, message: "Demo packages load only on the laptop demo, never on the shared site." };
  const db = getDb();
  const correlation_id = `demo-load-${Date.now()}`;
  const loaded: string[] = [];
  for (const name of DEMO_PACKAGES) {
    try {
      const result = await loadDemoPackage(db, name, { correlation_id });
      loaded.push(`${name} (${result.package_item_ids.length} files)`);
    } catch (error) {
      revalidatePath("/today");
      return { ok: false, message: `Stopped at ${name}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  revalidatePath("/today");
  revalidatePath("/rfps");
  return { ok: true, message: `Loaded ${loaded.join(", ")}.` };
}
