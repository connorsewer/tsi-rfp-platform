// D-494: the places on a drawn page that show writing no one has accounted for. Used by
// `redact-child.mjs`; pure, so the unit tests reach it. Plain JS on purpose: the child loads it as is.

const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** A dark run at least this long (pixels) is a rule line or a table border, not writing. */
const LINE = 60;
/** Ink is grouped in tiles this size (pixels); a tile with fewer ink pixels than `TILE_INK` is a speck. */
const TILE = 8;
const TILE_INK = 3;
/** Pixels a read word's box grows by on every side, so its own edges never count as unread. */
const WORD_PAD = 4;

/**
 * The places on a page that show ink no one has accounted for: dark pixels outside every black
 * box, every picture a person chose to keep and every word the engine read, less rule lines,
 * grouped into places. A place with at least `placeInk` ink pixels (about one small character)
 * is writing the engine did not read, so nothing proves what it says.
 */
export function unreadPlaces(data, width, height, covered, placeInk) {
  const n = width * height;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = lum(data, i * 4) < 160 ? 1 : 0;
  const ruled = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; ) {
      if (!dark[y * width + x]) { x++; continue; }
      let e = x;
      while (e < width && dark[y * width + e]) e++;
      if (e - x >= LINE) for (let k = x; k < e; k++) ruled[y * width + k] = 1;
      x = e;
    }
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; ) {
      if (!dark[y * width + x]) { y++; continue; }
      let e = y;
      while (e < height && dark[e * width + x]) e++;
      if (e - y >= LINE) for (let k = y; k < e; k++) ruled[k * width + x] = 1;
      y = e;
    }
  const cover = new Uint8Array(n);
  for (const r of covered)
    for (let y = Math.max(0, r.y0); y < Math.min(height, r.y1); y++) cover.fill(1, y * width + Math.max(0, r.x0), y * width + Math.min(width, r.x1));
  const tw = Math.ceil(width / TILE);
  const th = Math.ceil(height / TILE);
  const tiles = new Uint16Array(tw * th);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (dark[i] && !ruled[i] && !cover[i]) tiles[Math.floor(y / TILE) * tw + Math.floor(x / TILE)]++;
    }
  const seen = new Uint8Array(tw * th);
  const places = [];
  for (let t = 0; t < tw * th; t++) {
    if (seen[t] || tiles[t] < TILE_INK) continue;
    const place = { x0: Infinity, y0: Infinity, x1: -1, y1: -1, ink: 0 };
    const stack = [t];
    seen[t] = 1;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % tw;
      const cy = (c - cx) / tw;
      place.ink += tiles[c];
      place.x0 = Math.min(place.x0, cx * TILE);
      place.y0 = Math.min(place.y0, cy * TILE);
      place.x1 = Math.max(place.x1, Math.min(width, (cx + 1) * TILE));
      place.y1 = Math.max(place.y1, Math.min(height, (cy + 1) * TILE));
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
          const k = ny * tw + nx;
          if (!seen[k] && tiles[k] >= TILE_INK) {
            seen[k] = 1;
            stack.push(k);
          }
        }
    }
    if (place.ink >= placeInk) places.push(place);
  }
  return places;
}

/** Only a word the engine is sure of accounts for its ink: garbage read off a name proves nothing about it. */
export const sureRects = (words, floor) => words.filter((w) => w.conf >= floor).map(wordRect);
export const wordRect = (w) => ({ x0: Math.floor(w.bbox.x0) - WORD_PAD, y0: Math.floor(w.bbox.y0) - WORD_PAD, x1: Math.ceil(w.bbox.x1) + WORD_PAD, y1: Math.ceil(w.bbox.y1) + WORD_PAD });
