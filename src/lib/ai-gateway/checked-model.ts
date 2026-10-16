import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import type { Db } from "@/lib/domain/db";
import type { AiProvider } from "@/lib/domain/enums";
import { resolveModel } from "./providers";
import { getPrices, priceFor } from "./settings";
import { ROUGH_MAX_OUTPUT_TOKENS, ensureSpendAllowed, estimateCostUsd, estimateInputTokens, type SpendCheckContext } from "./spend";

type CallOptions = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0]["params"];

/**
 * D-182. The one way the app gets a language model: the provider's model with
 * the spend check in front of every step, as model middleware. A one-shot read is one step; a
 * schema retry is another; each step of a long Ask turn is checked again, so the last step of a
 * turn that went over is refused. `spend-guard.test.ts` fails if any other code makes a model.
 *
 * `standIn` answers in the provider's place for a test or a stored replay (Ask's eval runs). It
 * meets the same check, priced as the provider's model, so a replay runs the path a live turn runs.
 */
export function checkedModel(provider: AiProvider, modelId: string, ctx: SpendCheckContext, db: Db, standIn?: Exclude<LanguageModel, string>): LanguageModel {
  const check = async (params: CallOptions) => {
    const price = priceFor(await getPrices(db), modelId);
    const estimate = estimateCostUsd(estimateInputTokens(promptText(params)), params.maxOutputTokens ?? ROUGH_MAX_OUTPUT_TOKENS, price);
    await ensureSpendAllowed(provider, estimate, ctx, db);
  };
  return wrapLanguageModel({
    model: standIn ?? resolveModel(provider, modelId),
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        await check(params);
        return doGenerate();
      },
      wrapStream: async ({ doStream, params }) => {
        await check(params);
        return doStream();
      },
    },
  });
}

/**
 * D-234. A picture counts as this many characters of prompt (about 1,500 tokens, what a 2,000-pixel
 * picture costs at high detail), not as its bytes written out, which would read as a far larger prompt.
 */
export const PICTURE_PROMPT_CHARS = 6_000;

/** What the step sends: the messages so far, the tools it offers and the shape it asks for. Rough, like the estimate. */
export function promptText(params: Pick<CallOptions, "prompt" | "tools" | "responseFormat">): string {
  const picture = "x".repeat(PICTURE_PROMPT_CHARS);
  return JSON.stringify([params.prompt, params.tools ?? null, params.responseFormat ?? null], (_key, value) =>
    value && typeof value === "object" && value.type === "file" && typeof value.mediaType === "string" && value.mediaType.startsWith("image/") ? { type: "file", mediaType: value.mediaType, data: picture } : value,
  );
}
