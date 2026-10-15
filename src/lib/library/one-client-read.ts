/**
 * D-213. Reading whether a library answer was written for one client: the person's word
 * (`metadata.one_client`), else the tagging pass's read. No database here, so a page's client
 * components can read it too; `./one-client` sets the word.
 */

export interface OneClientMark {
  value: boolean;
  by: string;
  at: string;
}

/** The person's word on the entry, when there is one. */
export function oneClientMark(metadata: unknown): OneClientMark | null {
  const m = (metadata as { one_client?: unknown } | null)?.one_client;
  if (!m || typeof m !== "object" || typeof (m as { value?: unknown }).value !== "boolean") return null;
  const o = m as Partial<OneClientMark>;
  return { value: !!o.value, by: String(o.by ?? ""), at: String(o.at ?? "") };
}

/** The tagging pass's read, counted only on the text it read (as search.ts reads it). */
export function oneClientRead(metadata: unknown, content_hash: string | null | undefined): boolean {
  const e = (metadata as { enrichment?: { client_specific?: unknown; content_hash?: unknown } } | null)?.enrichment;
  return !!e?.client_specific && (!content_hash || !e.content_hash || e.content_hash === content_hash);
}

/** Whether drafting treats the entry as written for one client: the person's word, else the read. */
export function isOneClient(metadata: unknown, content_hash: string | null | undefined): boolean {
  return oneClientMark(metadata)?.value ?? oneClientRead(metadata, content_hash);
}

/**
 * The same test in SQL, over a `content_items` row named `c` (or none, for the bare table): the
 * person's word when it is there, else the tagging pass's read of the current text.
 */
export function oneClientSql(c = ""): string {
  const col = (x: string) => (c ? `${c}.${x}` : x);
  return `COALESCE(json_extract(${col("metadata")}, '$.one_client.value'), CASE WHEN json_extract(${col("metadata")}, '$.enrichment.client_specific') = 1 AND json_extract(${col("metadata")}, '$.enrichment.content_hash') = ${col("content_hash")} THEN 1 ELSE 0 END) = 1`;
}
