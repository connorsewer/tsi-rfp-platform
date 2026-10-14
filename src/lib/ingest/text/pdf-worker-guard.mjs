// The part every PDF-reading thread shares: open the file with pdf.js, run the reader on it, and post one message,
// `{ ok: true, ...result }` or `{ ok: false, message }`, as `runPdfWorker` (pdf.ts) waits for. pdf.ts watches memory and
// time and ends the thread. Plain JS on purpose: the thread loads this file as is, outside the Next build.
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
// Node build: no browser, no DOM. In Node it detects `isNodeJS` and runs its parser in-process
// (this thread), so no `GlobalWorkerOptions.workerSrc` setup is needed.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export async function readPdfInThread(options, read) {
  const data = new Uint8Array(fs.readFileSync(workerData.filePath));
  const loadingTask = getDocument({ data, isEvalSupported: false, disableFontFace: true, ...options });
  try {
    const doc = await loadingTask.promise;
    parentPort.postMessage({ ok: true, ...(await read(doc, workerData)) });
  } catch (err) {
    parentPort.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
  } finally {
    await loadingTask.destroy();
  }
}
