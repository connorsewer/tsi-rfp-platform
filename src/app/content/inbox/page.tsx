import Link from "next/link";

export const metadata = { title: "Inbox · Library · TSI RFX" };

/** Placeholder for WO-UI-32 (source inbox). The rail links here. */
export default function LibraryInboxPage() {
  return (
    <div>
      <h1 className="text-lg leading-6 font-semibold tracking-[-0.005em]">Inbox</h1>
      <div className="mt-4 rounded-md border border-dashed border-border-strong bg-surface px-6 py-10 text-center">
        <p className="text-sm">No change proposals yet. The source inbox fills when finals ingest lands.</p>
        <Link href="/content" className="mt-2 inline-block text-[13px] text-link hover:underline">
          Open the Library
        </Link>
      </div>
    </div>
  );
}
