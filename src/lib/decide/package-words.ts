import { monthDay } from "@/lib/format/date";

/**
 * A count the package made on the day it was made, said with that day, so it never reads as today's:
 * "On Sep 21: 30 days to the deadline". The RFP header says how long is left now (DESIGN rule 6).
 */
export function packageDaysLeft(days: number, generatedAt: string, zone?: string): string {
  return `On ${monthDay(generatedAt, zone)}: ${days} ${days === 1 ? "day" : "days"} to the deadline`;
}
