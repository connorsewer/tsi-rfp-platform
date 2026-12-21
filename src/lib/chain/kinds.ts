/**
 * Every kind of background run, loaded together so the worker started at boot can
 * run any row it finds. Each module defines its own kind (`defineJobKind`) when it loads.
 */
import "./steps";
import "@/lib/draft/batch";
import "@/lib/draft/check-answer";
import "@/lib/draft/notes";
import "@/lib/draft/consistency";
import "@/lib/library/cleanup-run";
import "@/lib/library/proposal-ai-read";
import "@/lib/export/response-read";
import "@/lib/rfp/buyer-suggestions";
import "@/lib/export/compliance-suggest";
import "@/lib/export/matrix-draft";
import "@/lib/evals/label-store";
import "@/lib/retention/purge";
import "@/lib/ingest/passages/ocr-job";
import "@/lib/media/picture-job";
import "@/lib/draft/proposal-summary";
import "@/lib/draft/proposal-letter";
import "@/lib/export/proposal/asks";
import "@/lib/review/expert-file-link";
import "@/lib/write/suggested-mark-run";

export { startWorker } from "./queue";
