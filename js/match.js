// Product name normalisation and fuzzy similarity, used to group the same
// product across receipts and to suggest "similar items".

import { fold } from './parser.js';

const NOISE = new Set(['the', 'and', 'with', 've', 'ile', 'und', 'mit', 'et', 'de', 'pc', 'pcs', 'adet', 'ad']);

// "Süt 1L  (Tam Yağlı)" -> "sut 1l tam yagli"
export function normalizeName(name) {
  return fold(name)
    .replace(/(\d)\s+(ml|l|lt|g|gr|kg|cl|oz|lb|pk|x)\b/g, '$1$2') // "1 L" -> "1l"
    .replace(/[^\p{L}\p{N}%\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(norm) {
  return norm.split(' ').filter((t) => t.length > 1 && !NOISE.has(t));
}

function trigrams(s) {
  const padded = `  ${s} `;
  const out = new Set();
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function dice(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return (2 * inter) / (a.size + b.size);
}

// 0..1, tolerant to OCR typos (trigrams) and word order (tokens)
export function similarity(a, b) {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(tokens(na));
  const tb = new Set(tokens(nb));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const jac = ta.size + tb.size - inter ? inter / (ta.size + tb.size - inter) : 0;
  // A token from one name contained in the other ("milk" in "whole milk 1l")
  const contained = [...ta].some((t) => t.length >= 4 && nb.includes(t)) || [...tb].some((t) => t.length >= 4 && na.includes(t));
  const tri = dice(trigrams(na), trigrams(nb));
  return Math.max(jac, tri, contained ? Math.max(0.5, tri) : 0);
}
