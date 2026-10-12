"use server";

import { serverAction } from "@/lib/actions/server";

/** D-029: one recheck link for one owner, defined once in `lib/people/directory-actions.ts`. The link comes back once, to the button only. */
export const makeRecheckPacket = serverAction("recheck_packet_make", (owner_id: string) => ({ owner_id }));
