import { formatBytes } from "./upload-limits";

/**
 * Client-safe: what a file control holds between picks. The browser's own input replaces its list
 * on every pick, so a second pick used to drop the first (Nikki's RFP never left the browser).
 * The shared FilePicker keeps the list here and writes it back into the input before the form posts.
 */
type Picked = Pick<File, "name" | "size" | "lastModified">;

/** One file's identity across picks: the same file picked twice is kept once. */
export const pickedKey = (f: Picked): string => `${f.name}\u0000${f.size}\u0000${f.lastModified}`;

/** A new pick adds to what was picked before (one-file controls replace it). */
export function addPicked<F extends Picked>(prev: readonly F[], next: readonly F[], multiple: boolean): F[] {
  if (!multiple) return next.slice(0, 1);
  const seen = new Set(prev.map(pickedKey));
  const added = next.filter((f) => {
    const key = pickedKey(f);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...prev, ...added];
}

export const removePicked = <F extends Picked>(files: readonly F[], key: string): F[] => files.filter((f) => pickedKey(f) !== key);

export const pickedBytes = (files: readonly Picked[]): number => files.reduce((n, f) => n + f.size, 0);

/** The count line beside the button: "Nothing picked yet", "1 file, 2.1 MB", "3 files, 4.2 MB". */
export function pickedLine(files: readonly Picked[]): string {
  if (files.length === 0) return "Nothing picked yet";
  return `${files.length} ${files.length === 1 ? "file" : "files"}, ${formatBytes(pickedBytes(files))}`;
}
