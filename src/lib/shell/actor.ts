/**
 * Who is acting. With sign-in off (the default, and every laptop copy) every write is attributed
 * to the RFP lead, as in the demo. With SIGN_IN=on each person signs in (D-089) and the acts
 * record them. AGENTS.md rule 12: actor and rationale on every human decision.
 */
export const DEMO_ACTOR_ID = "nikki.parker";
export const DEMO_ACTOR_TYPE = "user" as const;

/**
 * The scope that sees the whole team's queue on Today (every act, the keeper's library and
 * directory upkeep). It was the demo actor's view and stays everyone's view; "Mine" narrows it.
 */
export const TEAM_QUEUE = DEMO_ACTOR_ID;

export const SESSION_COOKIE = "rfx_session";

export const signInOn = (value = process.env.SIGN_IN) => value === "on";
