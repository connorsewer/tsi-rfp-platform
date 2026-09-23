/**
 * Library shelves: the handful of places Nikki's team looks for things. Written answers and
 * KB articles are shelves of their own; files from the SharePoint cleanup land on the shelf
 * their folder and filename name (import/document-classify.ts). Pure and client-safe.
 */

export const SHELVES = [
  "answers",
  "knowledge",
  "certifications",
  "insurance_and_tax",
  "people",
  "templates",
  "documents",
] as const;
export type Shelf = (typeof SHELVES)[number];

export const SHELF_LABELS: Record<Shelf, string> = {
  answers: "Answers",
  knowledge: "Knowledge articles",
  certifications: "Certifications",
  insurance_and_tax: "Insurance and tax",
  people: "People",
  templates: "Templates",
  documents: "Other documents",
};

export const isShelf = (v: unknown): v is Shelf => typeof v === "string" && (SHELVES as readonly string[]).includes(v);

/** A file's shelf is stored on the item; everything else follows from its type. */
export function shelfOf(item: { content_type: string; origin: string; metadata?: Record<string, unknown> | null }): Shelf {
  const stored = item.metadata?.shelf;
  if (isShelf(stored)) return stored;
  if (item.content_type === "attachment") return "documents";
  if (item.content_type === "atomic_answer" || item.content_type === "past_response_example") return "answers";
  return "knowledge";
}
