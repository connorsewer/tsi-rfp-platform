/**
 * D-447, for tests only. The ids unit fixtures act under as people. Live, a person has a `people` or
 * `accounts` row; every in-memory test database gets a `people` row for each of these (see `setup.ts`),
 * so the writer reads them as people. The rule is never widened to make a test pass: a fixture that acts
 * as a new person adds the id here, or seeds the row itself.
 */
export const FIXTURE_PEOPLE = [
  "a-nikki", "a-super_admin", "a.b", "alex.chen", "barb.smith", "connor", "connor.admin", "connor.laughlin",
  "dana", "dana.expert", "dani.ortiz", "dani.smathers", "hasan.zaidi", "joana", "joana.c", "joana.neal", "joana.ramos",
  "joana.reyes", "joana.silva", "joana.x", "joanna", "joanna.budish", "joanna.c", "joanna.cruz", "joanna.neal",
  "joanna.neal-2", "joanna.writer", "joel.petersen", "lucien.shnayderman", "neil", "neil.brooks", "neil.carter",
  "neil.harper", "neil.joseph", "neil.ortiz", "neil.r", "neil.thomas", "neil.walsh", "neil.writer", "nikki",
  "nikki.parker", "p-ryan", "review-1", "review-2", "ryan.hale", "sadie.adams", "sam.admin", "sarah.anderson",
  "sarah.sanchez", "tester", "val.ruiz", "vic.viewer", "walt.brennan", "wendy.one", "wyn.okafor",
] as const;
