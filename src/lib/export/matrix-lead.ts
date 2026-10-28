import { count } from "@/lib/format/count";

/** The matrix's lead: how many included rows are not in the response yet. "Answer" is Draft's word for a question's text, so it is not used here. */
export const placeLead = (nowhere: number) => (nowhere ? `${count(nowhere, "row")} ${nowhere === 1 ? "is" : "are"} not in the response yet` : "Every included row is in the response");
