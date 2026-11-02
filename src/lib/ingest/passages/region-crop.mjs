// D-351: where one small box of a page is drawn for the scanned-page engine, so only that box is ever
// rendered, never the whole page. Pure, so the size it allocates is tested without a file.

/** The box's place on the page enlarged by `scale` (top-left origin), with a margin, cut to the page: null when it is too small or too large to read. */
export function regionCrop(viewport, [x0, y0, x1, y1], maxPixels) {
  const margin = Math.max(y1 - y0, 4) * 0.6;
  const [ax, ay] = viewport.convertToViewportPoint(x0 - margin, y1 + margin);
  const [bx, by] = viewport.convertToViewportPoint(x1 + margin, y0 - margin);
  const left = Math.max(0, Math.floor(Math.min(ax, bx)));
  const top = Math.max(0, Math.floor(Math.min(ay, by)));
  const width = Math.min(Math.ceil(viewport.width) - left, Math.ceil(Math.abs(bx - ax)));
  const height = Math.min(Math.ceil(viewport.height) - top, Math.ceil(Math.abs(by - ay)));
  if (width < 2 || height < 2 || width * height > maxPixels) return null;
  return { left, top, width, height };
}
