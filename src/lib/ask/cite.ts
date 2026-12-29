/**
 * Citations. Ask cites a record by writing `[[id]]` after the
 * sentence it backs, where the id is one a tool returned in this conversation: a record's id, or
 * the path of a page it read. Anything else is dropped, never drawn: the model can't cite what it
 * didn't read. The chip's count and quotes come from the records when the panel draws them, for
 * the person reading, never from the model's words.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** An app path as a tool returns it: `/rfps/…/plan`, `/content/…?v=2#q-12`. */
const APP_PATH = /^\/(?!\/)[\w\-./[\]?=&%#:]{0,300}$/;
/** `[[style:…]]` is an answer's paragraph style (D-278) and `[[run:…]]`, `[[/run]]` a word style (D-653), never a citation. */
export const CITE = /\[\[(?!style:|run:|\/run\]\])([^[\]\s]{1,300})\]\]/g;

const pathOnly = (path: string) => path.replace(/[?#].*$/, "").replace(/(.)\/$/, "$1");

/** Every id and app path in a tool's output, added to `into`. */
export function citable(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") {
    for (const id of value.match(UUID) ?? []) into.add(id.toLowerCase());
    if (APP_PATH.test(value)) {
      into.add(value);
      into.add(pathOnly(value));
    }
  } else if (Array.isArray(value)) for (const v of value) citable(v, into);
  else if (value && typeof value === "object") for (const v of Object.values(value)) citable(v, into);
  return into;
}

const known = (token: string, ids: ReadonlySet<string>) => ids.has(token) || ids.has(token.toLowerCase()) || (token.startsWith("/") && ids.has(pathOnly(token)));

/**
 * The ids a text cites, each once in the order met, and the markers it wrote that no tool
 * returned. `text` comes back without those markers, so nothing draws them.
 */
export function citations(text: string, ids: ReadonlySet<string>): { text: string; cited: string[]; dropped: string[] } {
  const cited = new Set<string>();
  const dropped = new Set<string>();
  const clean = text.replace(CITE, (marker, token: string) => {
    if (known(token, ids)) {
      cited.add(token.startsWith("/") ? token : token.toLowerCase());
      return marker;
    }
    dropped.add(token);
    return "";
  });
  return { text: dropped.size ? clean.replace(/ +([.,;:!?])/g, "$1").replace(/ {2,}/g, " ") : text, cited: [...cited], dropped: [...dropped] };
}
