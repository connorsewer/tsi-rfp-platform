/** Submission time zones a person can pick, US first. Values are IANA names; the deadline is stored as wall time beside one. */
export const TIMEZONES = [
  ["America/New_York", "Eastern (New York)"],
  ["America/Chicago", "Central (Chicago)"],
  ["America/Denver", "Mountain (Denver)"],
  ["America/Phoenix", "Arizona (no DST)"],
  ["America/Los_Angeles", "Pacific (Los Angeles)"],
  ["America/Toronto", "Eastern (Toronto)"],
  ["America/Winnipeg", "Central (Winnipeg)"],
  ["America/Regina", "Saskatchewan (CST, no DST)"],
  ["America/Edmonton", "Mountain (Edmonton)"],
  ["America/Vancouver", "Pacific (Vancouver)"],
  ["America/Halifax", "Atlantic (Halifax)"],
  ["UTC", "UTC"],
] as const;

export const isTimezone = (value: string) => TIMEZONES.some(([zone]) => zone === value);
