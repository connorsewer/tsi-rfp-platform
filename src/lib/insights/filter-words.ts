/** The Period words the filter row, the views and the export share (D-327). No database here, so client code can read it. */
export const PERIODS = ["all", "12m", "quarter"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABEL: Record<Period, string> = { all: "All time", "12m": "Last 12 months", quarter: "This quarter" };
/** The period a comparison line reads against, e.g. "12 months before: 25%". */
export const PREVIOUS_LABEL: Record<Exclude<Period, "all">, string> = { "12m": "12 months before", quarter: "Quarter before" };

/** Leadership counts an open RFP as due when its deadline is this many days away or fewer. */
export const DUE_WINDOW_DAYS = 30;
