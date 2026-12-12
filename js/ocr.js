// On-device OCR with Tesseract.js (runs in the browser, free, works offline
// after the first use once the language data is cached).

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';

let scriptPromise;
let worker;
let workerLangs;

function loadScript() {
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = TESSERACT_URL;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the OCR engine. Check your internet connection (needed the first time only).'));
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

async function getWorker(langs, onProgress) {
  await loadScript();
  if (worker && workerLangs === langs) return worker;
  if (worker) await worker.terminate();
  worker = await window.Tesseract.createWorker(langs, 1, {
    logger: (m) => {
      if (onProgress && m.status) onProgress(m.status, m.progress || 0);
    },
  });
  await worker.setParameters({
    tessedit_pageseg_mode: '6', // one uniform block: keeps each receipt line (name ... price) together
    preserve_interword_spaces: '1',
  });
  workerLangs = langs;
  return worker;
}

/** Load a File/Blob into an ImageBitmap with EXIF rotation applied. */
export async function loadBitmap(blob) {
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

/** Resize to fit maxSide and return a JPEG blob (used for storage and the AI). */
export async function resizeToJpeg(blob, maxSide = 2000, quality = 0.85) {
  const bmp = await loadBitmap(blob);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
}

/** Greyscale + contrast stretch, upscaled so small receipt text is readable. */
async function preprocess(blob) {
  const bmp = await loadBitmap(blob);
  // Tesseract likes ~30px tall characters; receipts photographed whole tend to be small.
  const targetWidth = Math.min(2400, Math.max(1400, bmp.width));
  const scale = targetWidth / bmp.width;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;

  // Greyscale + histogram for percentile-based contrast stretch
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = g;
    hist[g]++;
  }
  const total = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > total * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > total * 0.02) { hi = v; break; } }
  const range = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let v = ((d[i] - lo) * 255) / range;
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * @param {Blob} blob receipt photo
 * @param {string} langs Tesseract languages, e.g. "eng" or "eng+tur"
 * @param {(status: string, progress: number) => void} onProgress
 * @returns {Promise<string>} recognised text
 */
export async function recognize(blob, langs = 'eng', onProgress) {
  const canvas = await preprocess(blob);
  const w = await getWorker(langs, onProgress);
  const { data } = await w.recognize(canvas);
  return data.text;
}
