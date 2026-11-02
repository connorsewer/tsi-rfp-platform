import { log as logLine } from "@/lib/log/logger";
import { SpendCeilingError } from "./contracts";
import { GenerateError } from "./gateway";
import { ProviderNotConfiguredError } from "./providers";
import { JudgeCallLimitError } from "./spend";
import { JudgeUnavailableError } from "./judge";

/**
 * What a person reads when an AI step fails: what happened and what they can do,
 * never a provider string, a spend figure or an env variable. The technical message still goes
 * to the server log and the `ai_runs` row. Anything that isn't a gateway failure is a refusal the
 * app worded itself, so it passes through. `service` names what couldn't be reached when the
 * failure is a network one outside the AI (the CRM, a buyer portal).
 */
export function plainError(err: unknown, service = "The AI service"): string {
  const log = () => logLine.error("ai", "step failed", { err });
  if (err instanceof SpendCeilingError) {
    log();
    // D-182: whose limit it was decides what the person can do about it.
    if (err.scope === "person") return `You have used ${err.period === "day" ? "today's" : "this week's"} AI allowance, so nothing was run. It starts again ${err.period === "day" ? "tomorrow" : "on Monday"}, or a super admin can raise it on Policy. You can still write this yourself.`;
    if (err.scope === "people") return "This week's AI spend for work people start has reached its share of the site's limit, so nothing was run. The app's own work goes on. It starts again on Monday, or an admin can raise it in Settings. You can still write this yourself.";
    return "This week's AI spend limit for this site has been reached, so nothing was run. It starts again on Monday, or an admin can raise it in Settings. You can still write this yourself.";
  }
  if (err instanceof JudgeCallLimitError) {
    log();
    return "Today's limit on AI checks has been reached, so these were not checked. They will run again tomorrow, or an admin can raise the limit in Settings.";
  }
  if (err instanceof JudgeUnavailableError) {
    log();
    return "The fact checker is not set up on this site, so these were not checked. An admin can add its key.";
  }
  if (err instanceof ProviderNotConfiguredError) {
    log();
    return "AI is not set up on this site yet, so nothing was run. You can still write this yourself.";
  }
  if (err instanceof GenerateError) {
    log();
    return err.status === "schema_invalid"
      ? "The AI's answer came back in a form the app could not use, so nothing was saved. Try again."
      : "The AI service did not answer, so nothing was saved. Try again in a minute.";
  }
  if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError" || /timed? ?out/i.test(err.message))) {
    log();
    return `${service === "The AI service" ? "The AI" : service} took too long to answer, so nothing was saved. Try again.`;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  // A provider or network string that got here some other way: never shown raw.
  if (/\b(api key|OPENAI_|ANTHROPIC_|TYPESAFE_|\.env\b|ECONN|ENOTFOUND|fetch failed|status code \d{3})/i.test(message)) {
    log();
    return `${service} could not be reached, so nothing was run. Try again in a minute.`;
  }
  return message || "Something went wrong, and nothing was saved. Try again.";
}
