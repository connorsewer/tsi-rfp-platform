/**
 * D-189 (S2f). The switch for an outside agent's acts: while AGENT_ACTS is "on", the agent surface
 * serves the action definitions (`./acts.ts`) in place of the ops they replace, and a person may
 * press an agent's card in Today. Off, the surface is the ops of D-079 exactly, and an agent's card
 * left from before reads as a plain request with its page. Staging first (D-104); Connor turns it on.
 */
export const agentActsOn = (env: Record<string, string | undefined> = process.env) => env.AGENT_ACTS === "on";
