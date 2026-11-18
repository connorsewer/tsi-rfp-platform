// The OCR engine as the children that draw and read pages start it (`ocr-child.mjs`, and the
// confidential redaction's `redact-child.mjs`). Plain JS on purpose: the children load it as is,
// outside the Next build.
//
// Nothing here reaches the network. The engine's files (worker, core, English data) are all taken from
// the installed packages by explicit path, and no language data is cached anywhere.
import path from "node:path";
import { createRequire } from "node:module";
import { createWorker } from "tesseract.js";

const require = createRequire(import.meta.url);
const packageDir = (name) => path.dirname(require.resolve(`${name}/package.json`));

/** A started engine for English. End it with `terminate()` after every file: it is never kept warm. */
export function startOcrWorker() {
  const langPath = path.join(packageDir("@tesseract.js-data/eng"), "4.0.0_best_int");
  const corePath = packageDir("tesseract.js-core");
  const workerPath = path.join(packageDir("tesseract.js"), "src/worker-script/node/index.js");
  // No download, no cache: the data is read from the package and nothing is written.
  return createWorker("eng", 1, { workerPath, corePath, langPath, gzip: true, cacheMethod: "none", cachePath: "/nonexistent", logger: () => {} });
}

/** The scale a page is drawn at: `dpi`, but never more than `maxSide` pixels on the long side or `maxPixels` in all. */
export function pageScale(base, { dpi, maxSide, maxPixels }) {
  const scale = Math.min(dpi / 72, maxSide / Math.max(base.width, base.height), Math.sqrt(maxPixels / (base.width * base.height)));
  return Math.max(scale, 0.5);
}
