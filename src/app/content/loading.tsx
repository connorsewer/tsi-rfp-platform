import { PageSkeleton } from "@/components/shell/page-skeleton";

export default function LibraryLoading() {
  return <PageSkeleton rows={8} label="Loading the library" />;
}
