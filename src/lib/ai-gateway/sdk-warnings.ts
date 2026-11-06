/**
 * The AI SDK's warning log, less one warning. A `z.record` in a schema sent to OpenAI (three of Ask's
 * tool inputs) carries `propertyNames: { type: "string" }`, which OpenAI doesn't take: the SDK drops it
 * and warns at error level on every Ask step, which buried real errors in the live log. JSON keys are
 * always strings, so nothing is lost. Every other warning is logged as the SDK logs it.
 */
interface SdkWarning {
  type: string;
  feature?: string;
  details?: string;
  setting?: string;
  message?: string;
}

const DROPPED = (w: SdkWarning) => w.type === "compatibility" && w.feature === "JSON Schema propertyNames";

/** The text the SDK writes for a warning (ai 7's `formatWarning`). */
function sdkText(w: SdkWarning, provider?: string, model?: string): string {
  const prefix = `AI SDK Warning${provider != null && model != null ? ` (${provider} / ${model})` : ""}:`;
  if (w.type === "unsupported" || w.type === "compatibility") {
    return `${prefix} The feature "${w.feature}" is ${w.type === "compatibility" ? "used in a compatibility mode" : "not supported"}.${w.details ? ` ${w.details}` : ""}`;
  }
  if (w.type === "deprecated") return `${prefix} Deprecated: "${w.setting}". ${w.message}`;
  if (w.type === "other") return `${prefix} ${w.message}`;
  return `${prefix} ${JSON.stringify(w, null, 2)}`;
}

export function logSdkWarnings({ warnings, provider, model }: { warnings: SdkWarning[]; provider?: string; model?: string }): void {
  for (const w of warnings) {
    if (DROPPED(w)) continue;
    process.emitWarning(sdkText(w, provider, model), { type: w.type === "deprecated" ? "DeprecationWarning" : "Warning" });
  }
}

/** ai 7 calls a function set here in place of its own logger. A setting already made (false, or another logger) stands. */
export function installSdkWarnings(): void {
  const g = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
  if (g.AI_SDK_LOG_WARNINGS === undefined) g.AI_SDK_LOG_WARNINGS = logSdkWarnings;
}
