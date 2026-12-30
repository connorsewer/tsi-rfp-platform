/**
 * D-436. Next loads a separate copy of every module in the start-up code, the API routes and the pages, so a value
 * changed at run time must live on `globalThis`, which every copy in one server process shares.
 */
const KEY = Symbol.for("signet.process-wide");

type Store = Map<string, unknown>;

function store(): Store {
  const g = globalThis as unknown as Record<symbol, Store | undefined>;
  return (g[KEY] ??= new Map());
}

/** The process's one value under `name`, made by the first copy that asks. */
export function processWide<T>(name: string, make: () => T): T {
  const s = store();
  if (!s.has(name)) s.set(name, make());
  return s.get(name) as T;
}
