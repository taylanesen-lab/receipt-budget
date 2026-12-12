// Turns raw OCR text from a receipt into { store, date, total, items[] }.
// Pure functions only (no DOM) so it can be unit-tested with Node.

const SKIP_WORDS = [
  // English
  'subtotal', 'sub total', 'sub-total', 'tax', 'vat', 'change', 'cash', 'card', 'visa',
  'mastercard', 'amex', 'debit', 'credit', 'balance', 'amount due', 'tip', 'payment',
  'tendered', 'paid', 'auth', 'approval', 'terminal', 'receipt', 'invoice', 'tel', 'phone',
  'thank', 'items sold', 'item count', 'savings', 'you saved', 'loyalty', 'points', 'rounding',
  // Turkish
  'toplam', 'ara toplam', 'kdv', 'topkdv', 'nakit', 'kredi', 'para ustu', 'odeme', 'fis',
  'tarih', 'saat', 'vergi', 'banka', 'kart', 'date', 'time',
  // German / French / Spanish / Dutch
  'summe', 'mwst', 'zwischensumme', 'ruckgeld', 'gegeben', 'tva', 'total ttc', 'rendu',
  'iva', 'cambio', 'efectivo', 'totaal', 'btw', 'wisselgeld',
];

const TOTAL_RE = /\b(total|toplam|genel toplam|summe|gesamt|amount due|balance due|grand total|totaal|importe)\b/;
const SUBTOTAL_RE = /\b(sub\s*-?\s*total|ara\s*toplam|zwischensumme|subtotal)\b/;
const DISCOUNT_RE = /\b(discount|indirim|rabatt|coupon|kupon|promo|remise|descuento|korting|savings)\b/;

// Strip accents and lowercase: "Para Üstü" -> "para ustu"
export function fold(s) {
  return (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .toLowerCase();
}

// "1.234,56" / "1,234.56" / "12,50" / "12.50" -> number
export function parseAmount(raw) {
  if (raw == null) return NaN;
  let s = String(raw).trim()
    .replace(/[Oo]/g, '0')
    .replace(/[Il|]/g, '1')
    .replace(/[^\d.,-]/g, '');
  const neg = s.startsWith('-') || /-$/.test(s);
  s = s.replace(/-/g, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  const dec = Math.max(lastDot, lastComma);
  if (dec === -1) return neg ? -Number(s) : Number(s);
  const intPart = s.slice(0, dec).replace(/[.,]/g, '');
  const fracPart = s.slice(dec + 1);
  const n = Number(`${intPart || '0'}.${fracPart}`);
  return neg ? -n : n;
}

// A price at (or near) the end of a line, e.g. "MILK 1L      1,29 A" or "EKMEK *12,50"
const PRICE_AT_END = /(-?\s?[*#«₺$€£]?\s?\d{1,3}(?:[ .,]\d{3})*[.,]\s?\d{2}|-?\s?[*#«₺$€£]?\s?\d+[.,]\s?\d{2})\s*-?\s*(?:[A-Za-z*%]{0,3}|TL|EUR|USD|GBP|\s\d)?\s*$/;
const QTY_RE = /(?<![\p{L}\d])(\d+(?:[.,]\d{1,3})?)\s*(?:x|\*|@|adet|ad\.?|pcs|stk|st|kg|lb)\s*(?:x|@)?\s*[*#₺$€£]?\s*(\d+[.,]\d{2})(?:\s*\/\s*(?:kg|lb|ad|st|pc))?/iu;
// OCR reads a leading quantity 1 as l, I or |
const fixQtyOcr = (line) => line.replace(/^([lI|])(\s*[x@*]\s*\d)/i, '1$2');

const TIME_HINT = /\b(am|pm|saat|time|uhr|uhrzeit|heure|hora|date|datum|tarih)\b/i;

function extractPrice(line) {
  // OCR often reads the decimal point as ':' or ';' ("1:19"). Fix it at the end of
  // the line unless the line looks like a date/time.
  if (/\d[:;]\d{2}\s*[A-Za-z*]{0,2}\s*$/.test(line) && !TIME_HINT.test(line) && !parseDate(line)) {
    line = line.replace(/(\d)[:;](\d{2})(\s*[A-Za-z*]{0,2}\s*)$/, '$1.$2$3');
  }
  const m = line.match(PRICE_AT_END);
  if (!m) return null;
  const text = m[1];
  const value = parseAmount(text.replace(/\s/g, ''));
  if (!Number.isFinite(value)) return null;
  const isNeg = /-/.test(m[0]);
  return { value: isNeg ? -Math.abs(value) : value, index: m.index };
}

function cleanName(name) {
  let n = name
    .replace(/^[\s*#.:\-]+/, '')
    .replace(/\b\d{7,}\b/g, ''); // barcodes / article numbers
  // Repeatedly strip trailing junk: symbols, tax codes like "%1", "S1", "%20", "18%", "520" (=%20), tax letters
  for (let i = 0; i < 4; i++) {
    const before = n;
    n = n
      .replace(/[\s*#_|~:.,\-]+$/, '')
      .replace(/\s+(?:[%S$54]\s?\d{1,2}|\d{1,2}\s?%|%)$/, '') // "%1", OCR: "S1", "520", "420"
      .replace(/\s+[«»]$/, '');
    if (n === before) break;
  }
  return n.replace(/[*_|#]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function letterCount(s) {
  return (s.match(/\p{L}/gu) || []).length;
}

const DATE_PATTERNS = [
  // 2026-12-01
  { re: /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/, order: 'YMD' },
  // 01.12.2026, 01/12/26
  { re: /\b(\d{1,2})[-/.](\d{1,2})[-/.]((?:20)?\d{2})\b/, order: 'XY' },
];

export function parseDate(text, dateOrder = 'DMY') {
  for (const { re, order } of DATE_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    let y, mo, d;
    if (order === 'YMD') {
      [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    } else {
      let a = Number(m[1]);
      let b = Number(m[2]);
      y = Number(m[3]);
      if (y < 100) y += 2000;
      // Unambiguous if one side is > 12
      if (a > 12) [d, mo] = [a, b];
      else if (b > 12) [mo, d] = [a, b];
      else if (dateOrder === 'MDY') [mo, d] = [a, b];
      else [d, mo] = [a, b];
    }
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return null;
}

// Remove OCR junk at line edges (paper edges / shadows read as "|", "{", ":" etc.)
function cleanLine(l) {
  let s = l.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s
      .replace(/(?:\s+[^\p{L}\d\s*#%$€£₺-]{1,3}|[|{}\[\]~`'"!_]+)$/u, '') // trailing "|", " {", " :"
      .replace(/^(?:[^\p{L}\d\s*#$€£₺-]{1,3}\s+|[|{}\[\]~`'"!_“”«»]+\s*)/u, '') // leading "| ", "{ "
      .trim();
    if (s === before) break;
  }
  return s;
}

/**
 * @param {string} text raw OCR text
 * @param {{dateOrder?: 'DMY'|'MDY'}} opts
 * @returns {{store: string, date: string|null, total: number|null, items: {name: string, qty: number, unitPrice: number, price: number}[]}}
 */
export function parseReceipt(text, opts = {}) {
  const lines = (text || '')
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(Boolean);

  // Store: first line near the top with enough letters and no price
  let store = '';
  for (const l of lines.slice(0, 6)) {
    if (letterCount(l) >= 3 && !extractPrice(l) && !parseDate(l)) {
      store = cleanName(l);
      break;
    }
  }

  const date = parseDate(text, opts.dateOrder);

  const items = [];
  let total = null;
  let pendingQty = null; // qty line printed before its item ("2 X 1,99")
  let pendingName = null; // name line whose price is on the next line
  let reachedTotal = false;

  const isSkip = (fn) => SKIP_WORDS.some((w) => fn === w || fn.startsWith(w + ' ') || fn.startsWith(w + ':') || fn.includes(' ' + w + ' ') || fn.endsWith(' ' + w));
  const addItem = (name, price, qty = 1, unitPrice = price) => {
    items.push({ name, qty, unitPrice: round2(unitPrice), price: round2(price) });
    pendingName = null;
  };

  for (const rawLine of lines) {
    const line = fixQtyOcr(rawLine);
    const f = fold(line);
    const price = extractPrice(line);

    if (TOTAL_RE.test(f) && !SUBTOTAL_RE.test(f) && price) {
      if (total == null) total = Math.abs(price.value);
      // Lines after the total are payment info, but only trust the cut-off once we have items
      if (items.length) reachedTotal = true;
      pendingName = null;
      continue;
    }
    if (reachedTotal) continue;

    // Quantity line, e.g. "2 X 1,99", "0,534 kg x 3,99/kg 2,13", "2 x 1.15   2.30"
    const q = line.match(QTY_RE);
    if (q && letterCount(cleanName(line.slice(0, q.index))) < 2) {
      const qty = parseAmount(q[1]);
      const unit = parseAmount(q[2]);
      const after = line.slice(q.index + q[0].length);
      const lineTotal = extractPrice(after);
      const nameAfter = cleanName(lineTotal ? after.slice(0, lineTotal.index) : after);
      const value = lineTotal ? lineTotal.value : round2(qty * unit);
      const last = items[items.length - 1];
      if (letterCount(nameAfter) >= 3) {
        addItem(nameAfter, value, qty, unit); // "2 x 1,99 PRODUCT 3,98"
      } else if (pendingName) {
        addItem(pendingName, value, qty, unit); // name was on the line above
      } else if (last && last.qty === 1 && Math.abs(last.price - qty * unit) < 0.02) {
        last.qty = qty; // qty line printed after its item
        last.unitPrice = round2(unit);
      } else {
        pendingQty = { qty, unit };
      }
      continue;
    }

    if (!price) {
      // Possibly an item name whose price is printed on the next line
      const name = cleanName(line);
      const fn = fold(name);
      pendingName = letterCount(name) >= 3 && !isSkip(fn) && !parseDate(line) && !TOTAL_RE.test(fn) ? name : null;
      continue;
    }

    const name = cleanName(line.slice(0, price.index));
    const fn = fold(name);

    if (DISCOUNT_RE.test(fn) || (price.value < 0 && items.length)) {
      const last = items[items.length - 1];
      if (last) {
        last.price = round2(last.price - Math.abs(price.value));
        last.discount = round2((last.discount || 0) + Math.abs(price.value));
      }
      pendingName = null;
      continue;
    }

    if (letterCount(name) < 2) {
      // price-only line: belongs to the name line above
      if (pendingName && price.value > 0) addItem(pendingName, price.value);
      continue;
    }
    if (isSkip(fn) || /^top\s?k[dao0]v/.test(fn) || price.value === 0) { pendingName = null; continue; }
    // Mostly digits/symbols with a couple of letters: OCR noise, not a product
    if (letterCount(name) < 3 && name.length > 4) { pendingName = null; continue; }

    if (pendingQty && Math.abs(pendingQty.qty * pendingQty.unit - price.value) < 0.02) {
      addItem(name, price.value, pendingQty.qty, pendingQty.unit);
    } else {
      addItem(name, price.value);
    }
    pendingQty = null;
  }

  return { store, date, total, items };
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}
