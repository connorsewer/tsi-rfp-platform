import type { LOCATOR_TYPE } from "@/lib/domain/enums";

/** One text chunk, ready to insert into `document_chunks`. `ordinal` is set by the caller. */
export interface ExtractedChunk {
  ordinal: number;
  locator_type: (typeof LOCATOR_TYPE)[number];
  locator_value: string;
  text: string;
  char_count: number;
}
