import Link from "next/link";

export default function ContentItemNotFound() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-md border border-dashed border-border-strong bg-surface px-6 py-10 text-center">
      <p className="text-sm">No library item with this id.</p>
      <Link href="/content" className="mt-2 inline-block text-[13px] text-link hover:underline">
        Back to the Library
      </Link>
    </div>
  );
}
