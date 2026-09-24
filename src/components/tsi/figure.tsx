"use client";

import NumberFlow, { type Format } from "@number-flow/react";
import { useSyncExternalStore } from "react";

const noop = () => () => {};

/**
 * A headline number. It counts up once when the page first paints, then follows the value.
 * NumberFlow keeps the digits tabular and honours reduced motion. The final value is always
 * in the text a screen reader gets, so nothing reads as zero while the digits roll.
 */
export function Figure({ value, format, suffix, prefix, className }: { value: number; format?: Format; suffix?: string; prefix?: string; className?: string }) {
  const mounted = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const text = `${prefix ?? ""}${new Intl.NumberFormat("en-US", format).format(value)}${suffix ?? ""}`;
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <NumberFlow aria-hidden value={mounted ? value : 0} format={format} prefix={prefix} suffix={suffix} willChange />
    </span>
  );
}
