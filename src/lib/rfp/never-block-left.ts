export const NEVER_BLOCK_LEFT: ReadonlySet<string> = new Set([
  "approve an answer that holds a blocked claim",
  "accept a change that adds a blocked claim",
  "approve a library entry as trusted with no note",
  "approve a library entry over a blocked claim with no note",
  "attach an expired library file to a bid",
  "attach a replaced library file to a bid",
]);
