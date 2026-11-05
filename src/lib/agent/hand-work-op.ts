import { z } from "zod";
import { handWork } from "@/lib/extract/hand-work";
import { define, untrusted, type Op } from "./ops";
import { superAdmin } from "./usage-op";

/**
 * D-392. A super admin's read of where people's hand work on Requirements went: each change split by what
 * it changed, per RFP and per file, with each file's latest read and whether its list is confirmed. Counts,
 * kinds and ids only; no requirement words and no names of people. RFP and file names are record text.
 */

/** The RFPs with the most changes, so a 90-day read stays small; totals still count every RFP. */
const MOST_RFPS = 25;

const NOT_SUPER_ADMIN = "requirements_hand_work is a super admin's: ask one to make a read-only key for it in Settings › Agents.";

export const HAND_WORK_OP: Op = define({
  name: "requirements_hand_work",
  title: "Requirements hand work",
  description:
    "A super admin's read of the changes people made to requirement rows over the last few days, split by what each changed (kind and to which kind, level, words, join, split, removed, added, moved, owner, heading print, gates), one at a time or in a batch, per RFP and per file with each file's latest read and whether its list is confirmed. Undone changes and practice RFPs are left out. No requirement words; no names of people.",
  kind: "read",
  input: {
    days: z.number().int().min(1).max(90).optional().describe("How many days back. Default 30."),
    rfp_id: z.string().optional().describe("One RFP only. Default every RFP."),
  },
  run: ({ db, agent }, { days, rfp_id }) => {
    if (!superAdmin(db, agent)) return { error: NOT_SUPER_ADMIN };
    const w = handWork(db, { days: days ?? 30, rfp_id });
    return {
      ...w,
      rfps_total: w.rfps.length,
      rfps: w.rfps.slice(0, MOST_RFPS).map((r) => ({
        ...r,
        name: untrusted(r.name, "record"),
        files: r.files.map((f) => ({ ...f, name: untrusted(f.name, "record"), confirmed: f.confirmed ? { at: f.confirmed.at, current: f.confirmed.current } : null })),
      })),
      note: "Counts of people's changes to requirement rows, after undone changes and their undos are taken out, without practice RFPs. A batch is one press that changed two or more rows. kind_changes reads 'from → to'. A row taken off and later put back counts once under removed and once under added.put_back. rfps lists the 25 RFPs with the most changes; totals count every RFP.",
    };
  },
});
