import { titleParts } from "@/lib/library/reading";

/**
 * X-6. An entry's title the same way on every list that names one: the Responsive area prefix quiet
 * ("ARM · Describe…"), "General" hidden, as Entries reads it (D-258).
 */
export function EntryTitle({ title }: { title: string }) {
  const { prefix, question } = titleParts(title);
  return (
    <>
      {prefix && <span className="font-normal text-tertiary">{prefix} · </span>}
      {question}
    </>
  );
}
