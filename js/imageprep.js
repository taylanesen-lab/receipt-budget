// Image clean-up for receipt OCR, on plain greyscale arrays (no DOM, testable).
//  1. find the receipt (bright paper) in the photo and crop to it
//  2. flatten uneven lighting / shadows
//  3. straighten (deskew) the text lines
//  4. scale so characters are a good size for Tesseract

const TARGET_WIDTH = 1700; // px across the receipt: ~40 chars of ~40px

export function toGray(rgba, w, h) {
  const g = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  return g;
}

export function resize(g, w, h, nw, nh) {
  nw = Math.max(1, Math.round(nw));
  nh = Math.max(1, Math.round(nh));
  const out = new Uint8ClampedArray(nw * nh);
  const sx = w / nw, sy = h / nh;
  if (sx >= 2 || sy >= 2) {
    // shrinking a lot: average boxes (avoids aliasing thin strokes away)
    for (let y = 0; y < nh; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (let x = 0; x < nw; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        let s = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) s += g[yy * w + xx];
        out[y * nw + x] = s / ((y1 - y0) * (x1 - x0));
      }
    }
    return { g: out, w: nw, h: nh };
  }
  for (let y = 0; y < nh; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), dy = fy - y0;
    for (let x = 0; x < nw; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), dx = fx - x0;
      const a = g[y0 * w + x0], b = g[y0 * w + x1], c = g[y1 * w + x0], d = g[y1 * w + x1];
      out[y * nw + x] = (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy;
    }
  }
  return { g: out, w: nw, h: nh };
}

function crop(g, w, h, x, y, cw, ch) {
  const out = new Uint8ClampedArray(cw * ch);
  for (let r = 0; r < ch; r++) out.set(g.subarray((y + r) * w + x, (y + r) * w + x + cw), r * cw);
  return { g: out, w: cw, h: ch };
}

function otsu(g) {
  const hist = new Float64Array(256);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = g.length - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/** Largest bright component above `thr`, with its row spans (holes from text filled). */
function largestBright(g, w, h, thr) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = null, label = 0;
  for (let start = 0; start < g.length; start++) {
    if (g[start] <= thr || labels[start]) continue;
    label++;
    let sp = 0, area = 0, minX = w, minY = h, maxX = 0, maxY = 0;
    stack[sp++] = start;
    labels[start] = label;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      area++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && g[p - 1] > thr && !labels[p - 1]) { labels[p - 1] = label; stack[sp++] = p - 1; }
      if (x < w - 1 && g[p + 1] > thr && !labels[p + 1]) { labels[p + 1] = label; stack[sp++] = p + 1; }
      if (y > 0 && g[p - w] > thr && !labels[p - w]) { labels[p - w] = label; stack[sp++] = p - w; }
      if (y < h - 1 && g[p + w] > thr && !labels[p + w]) { labels[p + w] = label; stack[sp++] = p + w; }
    }
    if (!best || area > best.area) best = { area, label, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }
  if (!best) return null;
  const spans = new Int32Array(h * 2).fill(-1);
  let filled = 0;
  for (let y = 0; y < h; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < w; x++) if (labels[y * w + x] === best.label) { if (a < 0) a = x; b = x; }
    spans[2 * y] = a;
    spans[2 * y + 1] = b;
    if (a >= 0) filled += b - a + 1;
  }
  // How rectangle-like is it? A receipt (even tilted a bit) fills most of its row spans
  // and those spans change smoothly; a lit patch of table doesn't.
  return { ...best, spans, filled, solidity: best.area / filled, frac: filled / (w * h) };
}

/** Find the receipt (bright, rectangular region) in a small greyscale copy of the photo. */
export function findPaper(g, w, h) {
  const t0 = otsu(g);
  let pick = null;
  for (const t of [t0, t0 + (255 - t0) * 0.25, t0 + (255 - t0) * 0.45, t0 + (255 - t0) * 0.6]) {
    const c = largestBright(g, w, h, Math.round(t));
    if (!c || c.frac < 0.015 || c.frac > 0.85) continue;
    // rectangularity: area of row spans vs. bounding box (rotated rects ~0.8+, blobs/bands lower)
    const rect = c.filled / (c.w * c.h);
    const score = rect * Math.min(1, c.solidity + 0.1);
    if (score < 0.55) continue;
    if (!pick || score > pick.score + 0.05) pick = { ...c, score };
  }
  if (!pick) return null;
  const mx = Math.round(pick.w * 0.02), my = Math.round(pick.h * 0.02);
  const x = Math.max(0, pick.x - mx), y = Math.max(0, pick.y - my);
  return { x, y, w: Math.min(w - x, pick.w + 2 * mx), h: Math.min(h - y, pick.h + 2 * my), spans: pick.spans, sw: w, sh: h };
}

/**
 * Bounding box of the printed text: regions dense in small dark strokes. Independent of
 * how bright the table is, so it works on white counters too.
 */
export function findTextBlock(g, w, h) {
  // dark-stroke response: pixel noticeably darker than its local neighbourhood mean
  const R = Math.max(2, Math.round(Math.max(w, h) / 200));
  const ii = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += g[y * w + x]; ii[(y + 1) * (w + 1) + x + 1] = ii[y * (w + 1) + x + 1] + row; }
  }
  const boxMean = (x0, y0, x1, y1) => {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(w, x1); y1 = Math.min(h, y1);
    return (ii[y1 * (w + 1) + x1] - ii[y0 * (w + 1) + x1] - ii[y1 * (w + 1) + x0] + ii[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  };
  const ink = new Uint8Array(w * h);
  const S = R + 1; // max stroke half-width we accept
  for (let y = S; y < h - S; y++) for (let x = S; x < w - S; x++) {
    const v = g[y * w + x];
    const m = boxMean(x - 3 * R, y - 3 * R, x + 3 * R + 1, y + 3 * R + 1);
    if (!(v < m * 0.82 && m > 60)) continue;
    // thin stroke: brighter on both sides (left & right, or above & below). An edge between
    // two surfaces is dark on one whole side only, so it isn't counted as text.
    const lim = v + (m - v) * 0.5;
    let l = false, r = false, u = false, d = false;
    for (let k = 1; k <= S; k++) {
      if (g[y * w + x - k] > lim) l = true;
      if (g[y * w + x + k] > lim) r = true;
      if (g[(y - k) * w + x] > lim) u = true;
      if (g[(y + k) * w + x] > lim) d = true;
    }
    if ((l && r) || (u && d)) ink[y * w + x] = 1;
  }
  // density of ink in cells; text cells have a moderate density (not solid dark areas)
  const C = Math.max(3, 2 * R);
  const cw = Math.ceil(w / C), ch = Math.ceil(h / C);
  const dense = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    let n = 0, t = 0;
    for (let y = cy * C; y < Math.min(h, (cy + 1) * C); y++) for (let x = cx * C; x < Math.min(w, (cx + 1) * C); x++) { n += ink[y * w + x]; t++; }
    const d = n / t;
    dense[cy * cw + cx] = d > 0.06 && d < 0.6 ? 1 : 0;
  }
  // close gaps between characters/lines: dilate 1 cell
  const dil = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    if (!dense[y * cw + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < ch && xx >= 0 && xx < cw) dil[yy * cw + xx] = 1;
    }
  }
  // connected components of text cells
  const lab = new Int32Array(cw * ch);
  const comps = [];
  for (let i = 0; i < dil.length; i++) {
    if (!dil[i] || lab[i]) continue;
    const id = comps.length + 1;
    const st = [i];
    lab[i] = id;
    let n = 0, x0 = cw, y0 = ch, x1 = 0, y1 = 0;
    while (st.length) {
      const p = st.pop();
      const x = p % cw, y = (p - x) / cw;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - cw, p + cw]) {
        if (q < 0 || q >= dil.length || lab[q] || !dil[q]) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === cw - 1)) continue;
        lab[q] = id;
        st.push(q);
      }
    }
    comps.push({ n, x0, y0, x1, y1 });
  }
  if (!comps.length) return null;
  comps.sort((a, b) => b.n - a.n);
  // start with the biggest text cluster, absorb nearby clusters (other lines / sections)
  const box = { ...comps[0] };
  const gap = Math.max(3, Math.round((box.x1 - box.x0 + 1) * 0.25));
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of comps) {
      if (c.n < 3) continue;
      const inside = c.x0 >= box.x0 && c.x1 <= box.x1 && c.y0 >= box.y0 && c.y1 <= box.y1;
      if (inside) continue;
      if (c.x1 >= box.x0 - gap && c.x0 <= box.x1 + gap && c.y1 >= box.y0 - gap && c.y0 <= box.y1 + gap) {
        box.x0 = Math.min(box.x0, c.x0); box.y0 = Math.min(box.y0, c.y0);
        box.x1 = Math.max(box.x1, c.x1); box.y1 = Math.max(box.y1, c.y1);
        grew = true;
      }
    }
  }
  return { x: box.x0 * C, y: box.y0 * C, w: Math.min(w, (box.x1 + 1) * C) - box.x0 * C, h: Math.min(h, (box.y1 + 1) * C) - box.y0 * C };
}

/** Divide by an estimate of the paper brightness: removes shadows and gradients. */
export function flattenLighting(g, w, h) {
  const B = Math.max(8, Math.round(Math.min(w, h) / 40)); // block size > character size
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  // local maximum per block = paper brightness (text is dark)
  let bg = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const vals = [];
      for (let y = by * B; y < Math.min(h, (by + 1) * B); y += 2) for (let x = bx * B; x < Math.min(w, (bx + 1) * B); x += 2) vals.push(g[y * w + x]);
      vals.sort((a, b) => a - b);
      bg[by * bw + bx] = vals[Math.floor(vals.length * 0.9)] || 255;
    }
  }
  // smooth the block grid (3x3 mean, twice)
  for (let pass = 0; pass < 2; pass++) {
    const nb = new Float32Array(bg.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) { s += bg[yy * bw + xx]; n++; }
      }
      nb[y * bw + x] = s / n;
    }
    bg = nb;
  }
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, y / B - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), dy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, x / B - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), dx = fx - x0;
      const b = (bg[y0 * bw + x0] * (1 - dx) + bg[y0 * bw + x1] * dx) * (1 - dy) + (bg[y1 * bw + x0] * (1 - dx) + bg[y1 * bw + x1] * dx) * dy;
      out[y * w + x] = (g[y * w + x] / Math.max(b, 20)) * 255;
    }
  }
  return out;
}

/** Stretch so the darkest ink is black and the paper white. */
export function stretchContrast(g) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let lo = 0, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > g.length * 0.005) { lo = v; break; } }
  const hi = 245;
  const range = Math.max(30, hi - lo);
  const out = new Uint8ClampedArray(g.length);
  for (let i = 0; i < g.length; i++) out[i] = ((g[i] - lo) * 255) / range;
  return out;
}

/** Angle (degrees) that makes text lines horizontal, via projection-profile sharpness. */
export function estimateSkew(g, w, h) {
  // ink = darkest ~7% of pixels (faded thermal print can be quite light)
  const hist = new Uint32Array(256);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let thr = 0;
  for (let acc = 0; thr < 255; thr++) { acc += hist[thr]; if (acc > g.length * 0.07) break; }
  thr = Math.min(thr, 170);
  const pts = [];
  for (let y = 0; y < h; y++) for (let x = (y & 1); x < w; x += 2) if (g[y * w + x] <= thr) pts.push(x, y);
  if (pts.length < 200) return 0;
  const score = (deg) => {
    const t = Math.tan((deg * Math.PI) / 180);
    // every row sampled + 2px bins: no aliasing that would favour exactly 0°
    const off = Math.ceil(Math.abs(t) * w) + 2;
    const bins = new Float64Array(((h + 2 * off) >> 1) + 2);
    for (let i = 0; i < pts.length; i += 2) bins[(pts[i + 1] - pts[i] * t + off) >> 1]++;
    let s = 0;
    for (let i = 0; i < bins.length; i++) s += bins[i] * bins[i];
    return s;
  };
  let best = 0, bestS = -1;
  for (let a = -12; a <= 12; a += 0.5) { const s = score(a); if (s > bestS) { bestS = s; best = a; } }
  for (let a = best - 0.4; a <= best + 0.4; a += 0.1) { const s = score(a); if (s > bestS) { bestS = s; best = a; } }
  return Math.round(best * 10) / 10;
}

export function rotate(g, w, h, deg) {
  if (Math.abs(deg) < 0.15) return { g, w, h };
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const nw = Math.ceil(Math.abs(w * c) + Math.abs(h * s)), nh = Math.ceil(Math.abs(w * s) + Math.abs(h * c));
  const out = new Uint8ClampedArray(nw * nh).fill(255);
  const cx = w / 2, cy = h / 2, ncx = nw / 2, ncy = nh / 2;
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      // inverse map: output -> source (rotating the text by -deg makes it level)
      const dx = x - ncx, dy = y - ncy;
      const sx = dx * c - dy * s + cx, sy = dx * s + dy * c + cy;
      if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) continue;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = y0 * w + x0;
      out[y * nw + x] = (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
    }
  }
  return { g: out, w: nw, h: nh };
}

/**
 * Full pipeline. Input: greyscale photo. Output: cleaned, cropped, level, scaled greyscale.
 * @returns {{g: Uint8ClampedArray, w: number, h: number, info: object}}
 */
export function prepareReceipt(g, w, h) {
  const info = {};
  // 1. locate the paper on a small copy
  const small = resize(g, w, h, w * Math.min(1, 500 / Math.max(w, h)), h * Math.min(1, 500 / Math.max(w, h)));
  const textSmall = resize(g, w, h, w * Math.min(1, 900 / Math.max(w, h)), h * Math.min(1, 900 / Math.max(w, h)));
  let text = findTextBlock(textSmall.g, textSmall.w, textSmall.h);
  if (text) {
    const f = small.w / textSmall.w; // to "small" coordinates
    text = { x: text.x * f, y: text.y * f, w: text.w * f, h: text.h * f };
    info.text = text;
  }
  let box = findPaper(small.g, small.w, small.h);
  // The paper box must contain the text and not be far bigger than it (else it's the table)
  if (box && text) {
    // (text detection also picks up the paper's edge/shadow, so compare overlap, not containment)
    const ix = Math.max(0, Math.min(box.x + box.w, text.x + text.w) - Math.max(box.x, text.x));
    const iy = Math.max(0, Math.min(box.y + box.h, text.y + text.h) - Math.max(box.y, text.y));
    const overlap = (ix * iy) / Math.min(text.w * text.h, box.w * box.h);
    if (overlap < 0.6 || box.w * box.h > 6 * text.w * text.h) box = null;
  }
  let img = { g, w, h };
  if (!box && text && text.w * text.h < 0.7 * small.w * small.h) {
    // fall back to the text block plus a margin
    const m = Math.max(text.w, text.h) * 0.04;
    const k = w / small.w;
    const x = Math.max(0, Math.floor((text.x - m) * k)), y = Math.max(0, Math.floor((text.y - m) * k));
    img = crop(g, w, h, x, y, Math.min(w - x, Math.ceil((text.w + 2 * m) * k)), Math.min(h - y, Math.ceil((text.h + 2 * m) * k)));
    info.crop = { x, y, w: img.w, h: img.h, from: 'text' };
  }
  if (box) {
    const k = w / small.w;
    const x = Math.floor(box.x * k), y = Math.floor(box.y * k);
    img = crop(g, w, h, x, y, Math.min(w - x, Math.ceil(box.w * k)), Math.min(h - y, Math.ceil(box.h * k)));
    info.crop = { x, y, w: img.w, h: img.h };
    // Paint background (outside the paper's row span, shrunk a little) white so it isn't read as text
    const inset = 1.5; // small-image pixels
    for (let r = 0; r < img.h; r++) {
      const sy = Math.min(box.sh - 1, Math.floor((y + r) / k));
      const a = box.spans[2 * sy], b = box.spans[2 * sy + 1];
      const left = a < 0 ? img.w : Math.max(0, Math.ceil((a + inset) * k) - x);
      const right = b < 0 ? -1 : Math.min(img.w - 1, Math.floor((b + 1 - inset) * k) - x);
      for (let c = 0; c < img.w; c++) if (c < left || c > right) img.g[r * img.w + c] = 255;
    }
  }
  // 2. bring to working size (receipt width ~ TARGET_WIDTH; cap upscaling at 3x)
  const scale = Math.min(3, TARGET_WIDTH / img.w);
  img = resize(img.g, img.w, img.h, img.w * scale, img.h * scale);
  info.scale = +scale.toFixed(2);
  // 3. flatten lighting, 4. deskew, then final contrast
  let flat = flattenLighting(img.g, img.w, img.h);
  // measure tilt on the central part only: edges/shadows around the paper would dominate
  const cx = Math.round(img.w * 0.15), cy = Math.round(img.h * 0.15);
  const centre = crop(flat, img.w, img.h, cx, cy, img.w - 2 * cx, img.h - 2 * cy);
  const probe = resize(centre.g, centre.w, centre.h, centre.w / 2, centre.h / 2);
  info.skew = estimateSkew(probe.g, probe.w, probe.h);
  const rot = rotate(flat, img.w, img.h, info.skew);
  return { g: stretchContrast(rot.g), w: rot.w, h: rot.h, info };
}
