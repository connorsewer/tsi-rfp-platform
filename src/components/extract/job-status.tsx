import { Spinner } from "@/components/ui/spinner";
import { FormError } from "@/components/tsi/form-error";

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
      <span role="status" className="inline-flex items-center gap-1.5 text-table text-activity">
        <Spinner className="size-3.5" />
        {job.progress_message ?? `${what} running`}
        {job.progress > 0 && `, ${Math.round(job.progress * 100)}%`}
      </span>
    );
  }
  if (job.status === "failed") {
    return (
      <FormError inline>
        The {what.toLowerCase()} didn&rsquo;t finish: {job.error ?? job.progress_message ?? "no detail recorded"}
      </FormError>
    );
  }
  return null;
}
