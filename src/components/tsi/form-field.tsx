"use client";

import * as React from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { cn } from "@/lib/utils";

/**
 * The one marker for a field a person may leave blank. The convention: mark only
 * optional fields; a field with no marker is needed. Never "(required)", never a swapped label.
 */
export function Optional({ className }: { className?: string }) {
  return <span className={cn("font-normal text-muted-foreground", className)}>(optional)</span>;
}

/**
 * A label, one control, an optional hint and an error, wired together: the label points
 * at the control and the hint and error are its description. Pass the control as the
 * child; it receives `id`, `aria-describedby` and `aria-invalid`. A field never widens the form it sits in:
 * a long chosen value ends in an ellipsis inside its control instead.
 */
export function FormField({
  label,
  optional = false,
  hint,
  error,
  orientation = "vertical",
  className,
  children,
}: {
  label: React.ReactNode;
  optional?: boolean;
  hint?: React.ReactNode;
  error?: string | null;
  orientation?: "vertical" | "horizontal";
  className?: string;
  children: React.ReactElement<{ id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean }>;
}) {
  const id = React.useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  const control = React.cloneElement(children, {
    id: children.props.id ?? id,
    "aria-describedby": describedBy,
    "aria-invalid": error ? true : undefined,
  });
  return (
    <Field orientation={orientation} data-invalid={error ? true : undefined} className={cn("min-w-0 gap-1.5", className)}>
      <FieldLabel htmlFor={children.props.id ?? id} className="text-table">
        {label}
        {optional && <Optional />}
      </FieldLabel>
      {control}
      {hint && <FieldDescription id={hintId}>{hint}</FieldDescription>}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

