import type { Role } from "@/lib/auth/accounts";

/**
 * D-272. The steps of a "How do I…" answer, as data: the page a way starts on, then each control a
 * person presses, by the name it shows. ⌘K and the tour show the words; Ask reads the steps
 * (`app_help`), so it names only controls the app has. `labels.test.ts` fails a PR that renames a
 * control without changing the steps that name it.
 */
export type PressKind = "button" | "menu" | "item" | "tab" | "link" | "field" | "filter" | "key";

export interface Press {
  kind: PressKind;
  /**
   * The control's name, as it shows. A "#" stands for a number the control counts ("Approve # clean").
   * A key is the key itself ("⌘K").
   */
  name: string;
}

export interface HowWay {
  /** The page it starts on, by its route as `src/app` names it: `/rfps/[rfp_id]/plan`. */
  start: string;
  /** In order. Empty when opening the page is all it takes. */
  press: Press[];
}

/** Roles from least to most: a viewer reads, a writer works, a super admin also runs the workspace. */
export const ROLE_ORDER: readonly Role[] = ["viewer", "writer", "super_admin"];

export const atLeast = (role: Role, least: Role) => ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(least);

const WHO: Record<Role, string> = { viewer: "anyone", writer: "a writer or a super admin", super_admin: "a super admin" };
export const whoWords = (role: Role) => WHO[role];

/** One way as a person reads it: "More for this RFP › Change deal owner, lead or writer". */
export const pressLine = (press: readonly Press[]) => press.map((p) => p.name).join(" › ");
