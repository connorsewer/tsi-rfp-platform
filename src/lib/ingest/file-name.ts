import path from "node:path";

/**
 * An uploaded file's own name, kept as the person sent it (BR-007) but never a path. A browser
 * sends the bare name, yet a crafted form post can send "../../x", and the name is joined into
 * a storage path. Directory parts, control characters, "." and ".." go; everything else stays.
 */
export function safeFileName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(-200);
  return !clean || clean === "." || clean === ".." ? "upload" : clean;
}

/** `dir/name`, refusing any result that lands outside `dir`. */
export function pathInside(dir: string, name: string): string {
  const root = path.resolve(dir);
  const full = path.resolve(root, name);
  if (!full.startsWith(root + path.sep)) throw new Error(`Refused a file path outside ${dir}.`);
  return path.join(dir, name);
}
