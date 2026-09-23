"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { createContentItem } from "@/lib/library/edit";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

/** A hand-written entry. Topics come from its words, the same keyword table the import uses. */
export async function createEntry(input: { title: string; body: string }): Promise<{ ok: boolean; message: string; id?: string }> {
  const result = createContentItem(getDb(), {
    title: input.title,
    body: input.body,
    domain_tags: domainTagsFor("", `${input.title} ${input.body}`),
    actor_id: DEMO_ACTOR_ID,
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath("/content");
  return { ok: true, message: "Entry saved as version 1. It's unreviewed until its owner records trust.", id: result.item.content_item_id };
}
