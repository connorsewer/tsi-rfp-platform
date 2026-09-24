"use client";

import NumberFlow, { type Format } from "@number-flow/react";

/**
 * A headline number. It paints at its value and only rolls when the value changes on the same
 * page (audit 2 IN-10: counting up from 0 on every view switch was motion without news).
 * The final value is always in the text a screen reader gets.
 */
export function Figure({ value, format, suffix, prefix, className }: { value: number; format?: Format; suffix?: string; prefix?: string; className?: string }) {
  const text = `${prefix ?? ""}${new Intl.NumberFormat("en-US", format).format(value)}${suffix ?? ""}`;
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <NumberFlow aria-hidden value={value} format={format} prefix={prefix} suffix={suffix} />
    </span>
  );
}
