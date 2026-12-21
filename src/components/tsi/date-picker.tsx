"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useZone } from "@/components/shell/zone";
import { addDays, addMonths, clampDay, dayLabel, dayName, shortDayLabel, isIsoDay, monthGrid, monthTitle, outOfRange, parseTypedDay, sameMonth, todayIn, weekday } from "@/lib/format/calendar";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * The one date control, in place of the browser's own date field (which looks
 * different in every browser and speaks its own language). The closed picker reads the day in
 * words; open, it is a field to type the day in ("2026-11-17", "Nov 17"), which moves the grid as it
 * reads and picks on Enter, over a month grid the keyboard drives: Arrow Down from the field into it,
 * arrows by day and week, Home and End to the week's ends, Page Up and Page Down by month (with
 * Shift, by year), Enter to pick, Escape to close.
 * The value is a yyyy-mm-dd string, as the date field's was, and a `name` posts it with the form.
 */
export function DatePicker({
  id,
  value,
  onChange,
  min,
  max,
  name,
  form,
  required,
  disabled,
  autoFocus,
  placeholder = "Choose a date",
  "aria-label": ariaLabel,
  className,
  short = false,
}: {
  id?: string;
  value: string;
  onChange: (day: string) => void;
  min?: string | null;
  max?: string | null;
  name?: string;
  form?: string;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  "aria-label"?: string;
  className?: string;
  /** Leave the weekday out of the closed field ("Mar 1, 2026"), for a narrow table column where it would cut the year. */
  short?: boolean;
}) {
  const zone = useZone();
  const [open, setOpen] = useState(false);
  const picked = isIsoDay(value) ? value : "";
  const [focus, setFocus] = useState(() => clampDay(picked || todayIn(zone), min, max));
  const grid = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  const [typed, setTyped] = useState("");
  const [typedWrong, setTypedWrong] = useState<string | null>(null);

  // Opening starts on the picked day (or today), inside the allowed range, with the field empty.
  const openAt = (next: boolean) => {
    if (next) {
      setFocus(clampDay(picked || todayIn(zone), min, max));
      setTyped("");
      setTypedWrong(null);
    }
    moved.current = false;
    setOpen(next);
  };

  // Focus follows the roving day after each key or month button that moves it.
  useEffect(() => {
    if (!open || !moved.current) return;
    const el = grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`);
    el?.focus();
  }, [open, focus]);

  const choose = (day: string) => {
    if (outOfRange(day, min, max)) return;
    onChange(day);
    setOpen(false);
  };

  const move = (day: string) => {
    moved.current = true;
    setFocus(clampDay(day, min, max));
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, () => string> = {
      ArrowLeft: () => addDays(focus, -1),
      ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7),
      ArrowDown: () => addDays(focus, 7),
      Home: () => addDays(focus, -weekday(focus)),
      End: () => addDays(focus, 6 - weekday(focus)),
      PageUp: () => addMonths(focus, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focus, e.shiftKey ? 12 : 1),
    };
    const to = step[e.key];
    if (!to) return;
    e.preventDefault();
    move(to());
  };

  const today = todayIn(zone);

  const onType = (text: string) => {
    setTyped(text);
    setTypedWrong(null);
    const day = parseTypedDay(text, today);
    // The grid follows what the field reads; focus stays in the field.
    if (day) setFocus(clampDay(day, min, max));
  };

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
      return;
    }
    if (e.key !== "Enter") return;
    // Enter picks the typed day; it never sends the form around the picker.
    e.preventDefault();
    const day = parseTypedDay(typed, today);
    if (!day) return setTypedWrong("Type a day like 2026-11-17 or Nov 17.");
    if (min && day < min) return setTypedWrong(`Pick ${dayLabel(min)} or later.`);
    if (max && day > max) return setTypedWrong(`Pick ${dayLabel(max)} or earlier.`);
    choose(day);
  };

  const fieldId = `${id ?? "date"}-typed`;
  const days = monthGrid(focus);
  const weeks = Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const shown = picked ? (short ? shortDayLabel(picked) : dayLabel(picked)) : placeholder;

  return (
    <Popover open={open} onOpenChange={openAt}>
      {name && <input type="hidden" name={name} form={form} value={picked} />}
      <PopoverTrigger
        id={id}
        disabled={disabled}
        autoFocus={autoFocus}
        data-date={picked}
        aria-required={required || undefined}
        aria-label={ariaLabel ? `${ariaLabel}: ${picked ? dayName(picked) : "none picked"}` : undefined}
        className={cn(
          "inline-flex h-(--control-h) w-44 min-w-0 items-center gap-2 rounded-sm border border-input bg-surface px-2 text-left text-table tabular-nums outline-none focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-50",
          !picked && "text-muted-foreground",
          className,
        )}
      >
        <CalendarDays aria-hidden className="size-3.5 shrink-0 text-tertiary" />
        <span className="min-w-0 truncate">{shown}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto gap-2 p-2"
        initialFocus={() => field.current ?? true}
        aria-label={ariaLabel ? `${ariaLabel}, calendar` : "Calendar"}
      >
        <div className="grid gap-1 px-1">
          <Input
            ref={field}
            id={fieldId}
            value={typed}
            onChange={(e) => onType(e.target.value)}
            onKeyDown={onFieldKey}
            aria-label={ariaLabel ? `${ariaLabel}, type a day` : "Type a day"}
            aria-invalid={typedWrong ? true : undefined}
            aria-describedby={typedWrong ? `${fieldId}-wrong` : undefined}
            placeholder="2026-11-17 or Nov 17"
            autoComplete="off"
            className="h-7 text-table tabular-nums"
          />
          {typedWrong && (
            <FormError id={`${fieldId}-wrong`} inline className="text-meta">
              {typedWrong}
            </FormError>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 px-1">
          <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous month" onClick={() => move(addMonths(focus, -1))}>
            <ChevronLeft aria-hidden />
          </Button>
          <h2 aria-live="polite" className="text-table font-semibold">
            {monthTitle(focus)}
          </h2>
          <Button type="button" size="icon-xs" variant="ghost" aria-label="Next month" onClick={() => move(addMonths(focus, 1))}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
        <div ref={grid} role="grid" aria-label={monthTitle(focus)} onKeyDown={onKey} className="grid gap-0.5">
          <div role="row" className="grid grid-cols-7 gap-0.5">
            {WEEKDAYS.map((d, i) => (
              <span key={d} role="columnheader" aria-label={WEEKDAY_NAMES[i]} className="grid h-6 place-items-center text-meta text-tertiary">
                {d}
              </span>
            ))}
          </div>
          {weeks.map((week) => (
            <div key={week[0]} role="row" className="grid grid-cols-7 gap-0.5">
              {week.map((day) => {
                const off = outOfRange(day, min, max);
                const selected = day === picked;
                return (
                  <span key={day} role="gridcell" aria-selected={selected}>
                    <button
                      type="button"
                      data-day={day}
                      tabIndex={day === focus ? 0 : -1}
                      disabled={off}
                      aria-label={day === today ? `${dayName(day)}, today` : dayName(day)}
                      aria-current={day === today ? "date" : undefined}
                      onClick={() => choose(day)}
                      onFocus={() => setFocus(day)}
                      className={cn(
                        "grid size-8 place-items-center rounded-sm text-table tabular-nums outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring disabled:cursor-not-allowed disabled:text-tertiary disabled:line-through disabled:hover:bg-transparent",
                        !sameMonth(day, focus) && "text-tertiary",
                        day === today && "font-semibold underline underline-offset-4",
                        selected && "bg-primary text-primary-foreground hover:bg-primary",
                      )}
                    >
                      {Number(day.slice(8))}
                    </button>
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-1 pt-2">
          <Button type="button" size="xs" variant="ghost" disabled={outOfRange(today, min, max)} onClick={() => choose(today)}>
            Today
          </Button>
          {!required && picked && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
            >
              Clear
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
