/**
 * D-373. Controls under 44 px on a phone when press-areas.spec.ts came in, by page (158 on 26 pages). The test fails
 * when a page has more, and when it has fewer: lower the count in the same pull request, so this list only goes down.
 * Most are list rows whose link is 22 px tall and selects and segments drawn at 40 to 42 px.
 */
export const PRESS_AREAS_LEFT: Record<string, number> = {
  "/content": 15,
  "/content/facts": 2,
  "/content/inbox": 1,
  "/content/review": 7,
  "/insights": 7,
  "/insights?view=fix": 17,
  "/insights?view=library": 6,
  "/insights?view=team": 3,
  "/intake": 2,
  "/policy": 4,
  "/rfps/[sgi]/decision": 7,
  "/rfps/[sgi]/drafting": 1,
  "/rfps/[sgi]/drafting/document": 11,
  "/rfps/[sgi]/drafting/library": 15,
  "/rfps/[sgi]/drafting/proposal": 7,
  "/rfps/[sgi]/drafting/registry": 3,
  "/rfps/[sgi]/export": 1,
  "/rfps/[sgi]/package": 1,
  "/rfps/[sgi]/qa": 2,
  "/rfps/[sgi]/requirements": 6,
  "/rfps/[sgi]/submission": 5,
  "/rfps/[sgi]/timeline": 17,
  "/settings": 1,
  "/settings/agents": 5,
  "/settings/system": 6,
  "/today": 6,
};
