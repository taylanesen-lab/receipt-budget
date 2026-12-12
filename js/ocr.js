// On-device OCR with Tesseract.js (runs in the browser, free, works offline
// after the first use once the language data is cached).

import { toGray, prepareReceipt } from './imageprep.js';

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';

let scriptPromise;
let worker;
let workerLangs;
/** The cleaned image + steps of the last scan, for the "what the scanner saw" view. */
export let lastDebug = null;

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

/** Crop to the receipt, flatten lighting, straighten and scale (see imageprep.js). */
async function preprocess(blob) {
  const bmp = await loadBitmap(blob);
  // keep plenty of pixels: the receipt is often only part of the photo
  const k = Math.min(1, 3200 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const gray = toGray(ctx.getImageData(0, 0, w, h).data, w, h);
  const out = prepareReceipt(gray, w, h);
  const oc = document.createElement('canvas');
  oc.width = out.w;
  oc.height = out.h;
  const octx = oc.getContext('2d');
  const id = octx.createImageData(out.w, out.h);
  for (let i = 0, j = 0; j < out.g.length; i += 4, j++) {
    id.data[i] = id.data[i + 1] = id.data[i + 2] = out.g[j];
    id.data[i + 3] = 255;
  }
  octx.putImageData(id, 0, 0);
  return { canvas: oc, info: out.info };
}

/**
 * @param {Blob} blob receipt photo
 * @param {string} langs Tesseract languages, e.g. "eng" or "eng+tur"
 * @param {(status: string, progress: number) => void} onProgress
 * @returns {Promise<string>} recognised text
 */
export async function recognize(blob, langs = 'eng', onProgress) {
  const { canvas, info } = await preprocess(blob);
  const w = await getWorker(langs, onProgress);
  const { data } = await w.recognize(canvas);
  lastDebug = { canvas, info };
  return data.text;
}
