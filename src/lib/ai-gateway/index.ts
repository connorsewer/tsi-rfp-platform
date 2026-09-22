import { generate } from "./gateway";
import { judge } from "./judge";
import type { AiGateway } from "./contracts";

/** The one `AiGateway` implementation (contract in ./contracts.ts). */
export const gateway: AiGateway = { generate, judge };

export { SpendCeilingError } from "./contracts";
export { GenerateError } from "./gateway";
export { ProviderNotConfiguredError } from "./providers";
