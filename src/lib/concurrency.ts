/**
 * `items.map(fn)` with at most `limit` calls in flight, results in input order. For judge
 * calls: each is a short network round trip, so a draft's checks finish in about the time
 * of its slowest few instead of the sum of all of them.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
