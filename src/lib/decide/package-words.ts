import { monthDay } from "@/lib/format/date";

/** Said with the package's day so it never reads as today's (DESIGN rule 6). */
export function packageDaysLeft(days: number, generatedAt: string, zone?: string): string {
  return `On ${monthDay(generatedAt, zone)}: ${days} ${days === 1 ? "day" : "days"} to the deadline`;
}
