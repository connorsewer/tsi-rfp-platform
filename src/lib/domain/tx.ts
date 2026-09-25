import type { Db } from "./db";

/** A transaction handle, as drizzle's `db.transaction` callback receives it. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Lets a helper written against Db run inside a transaction: the one place that cast lives. */
export const txDb = (tx: Tx): Db => tx as unknown as Db;
