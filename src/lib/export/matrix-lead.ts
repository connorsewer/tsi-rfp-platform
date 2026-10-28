import { count } from "@/lib/format/count";

/** The matrix's lead: how many included rows have no place in the response. "Answer" is Draft's word for a question's text, so it is not used here. */
export const placeLead = (nowhere: number) => (nowhere ? `${count(nowhere, "row")} ${nowhere === 1 ? "has" : "have"} no place in the response yet` : "Every included row has a place in the response");
