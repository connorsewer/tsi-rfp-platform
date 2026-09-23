import { LoaderCircle } from "lucide-react";

export interface JobLine {
  status: string;
  progress: number;
  progress_message: string | null;
  error: string | null;
}

/** package.md JobStatus: "Reading the package, 40%" while it runs; the error in form-error style when it failed. */
export function JobStatus({ job, what }: { job: JobLine | null | undefined; what: string }) {
  if (!job) return null;
  if (job.status === "running" || job.status === "queued") {
    return (
      <span role="status" className="inline-flex items-center gap-1.5 text-[13px] text-activity">
        <LoaderCircle aria-hidden className="size-3.5 animate-[tsi-spin_900ms_linear_infinite]" />
        {job.progress_message ?? `${what} running`}
        {job.progress > 0 && `, ${Math.round(job.progress * 100)}%`}
      </span>
    );
  }
  if (job.status === "failed") {
    return (
      <span role="alert" className="text-[13px] text-gov-contradicts">
        The {what.toLowerCase()} didn&rsquo;t finish: {job.error ?? job.progress_message ?? "no detail recorded"}
      </span>
    );
  }
  return null;
}
