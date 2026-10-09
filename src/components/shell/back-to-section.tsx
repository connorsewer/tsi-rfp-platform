"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";

/** The section a dead address sits in, as the breadcrumb names it; Today when it sits in none. */
const SECTIONS: Array<[RegExp, string, string]> = [
  [/^\/rfps(\/|$)/, "/rfps", "RFPs"],
  [/^\/intake(\/|$)/, "/intake", "Intake"],
  [/^\/content(\/|$)/, "/content", "Library"],
  [/^\/people(\/|$)/, "/people", "People"],
  [/^\/insights(\/|$)/, "/insights", "Insights"],
  [/^\/settings(\/|$)/, "/settings", "Settings"],
];

export function sectionOf(path: string): { href: string; name: string } {
  const hit = SECTIONS.find(([re]) => re.test(path));
  return hit ? { href: hit[1], name: hit[2] } : { href: "/today", name: "Today" };
}

/** Audit B12: a dead link offers the way back to where it was meant to lead. */
export function BackToSection() {
  const { href, name } = sectionOf(usePathname() ?? "/");
  return (
    <Button variant="secondary" render={<Link href={href} />} nativeButton={false}>
      Back to {name}
    </Button>
  );
}
