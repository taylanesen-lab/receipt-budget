// Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt, parseAmount, parseDate } from '../js/parser.js';
import { similarity, normalizeName } from '../js/match.js';

test('parseAmount handles separators', () => {
  assert.equal(parseAmount('12,50'), 12.5);
  assert.equal(parseAmount('12.50'), 12.5);
  assert.equal(parseAmount('1.234,56'), 1234.56);
  assert.equal(parseAmount('1,234.56'), 1234.56);
  assert.equal(parseAmount('-0,99'), -0.99);
  assert.equal(parseAmount('1O.5O'), 10.5); // OCR O->0
});

test('parseDate', () => {
  assert.equal(parseDate('Date: 05/11/2026 14:22'), '2026-11-05');
  assert.equal(parseDate('05/11/2026', 'MDY'), '2026-05-11');
  assert.equal(parseDate('2026-03-09'), '2026-03-09');
  assert.equal(parseDate('TARIH: 28.02.26'), '2026-02-28');
  assert.equal(parseDate('12/31/2026'), '2026-12-31');
});

test('US grocery receipt', () => {
  const text = `
WHOLE FOODS MARKET
123 Main St, Austin TX
11/28/2026 10:42 AM
ORG BANANAS          1.29 F
0.75 lb @ 1.72 /lb
MILK 2% 1GAL         4.49 F
EGGS LARGE 12CT      3.99 F
  COUPON            -0.50
BREAD SOURDOUGH      5.99 F
2 @ 1.25
SPARKLING WATER      2.50 F
SUBTOTAL            17.76
TAX                  0.00
TOTAL               17.76
VISA ************1234  17.76
CHANGE               0.00
THANK YOU`;
  const r = parseReceipt(text, { dateOrder: 'MDY' });
  assert.equal(r.store, 'WHOLE FOODS MARKET');
  assert.equal(r.date, '2026-11-28');
  assert.equal(r.total, 17.76);
  const names = r.items.map((i) => i.name);
  assert.deepEqual(names, ['ORG BANANAS', 'MILK 2% 1GAL', 'EGGS LARGE 12CT', 'BREAD SOURDOUGH', 'SPARKLING WATER']);
  assert.equal(r.items[2].price, 3.49); // coupon applied
  assert.equal(r.items[4].qty, 2);
  assert.equal(r.items[4].unitPrice, 1.25);
  const sum = r.items.reduce((a, i) => a + i.price, 0);
  assert.ok(Math.abs(sum - 17.76) < 0.011, `sum ${sum}`);
});

test('Turkish receipt', () => {
  const text = `
MIGROS TICARET A.S.
TARIH: 01.12.2026 SAAT: 18:03
FIS NO: 0045
2 X 12,50
EKMEK                 %1 *25,00
SUT 1 LT              %1 *34,90
DOMATES KG            %1 *41,75
TOPKDV                    *1,01
TOPLAM                  *101,65
NAKIT                   *200,00
PARA USTU                *98,35`;
  const r = parseReceipt(text);
  assert.equal(r.store, 'MIGROS TICARET A.S');
  assert.equal(r.date, '2026-12-01');
  assert.equal(r.total, 101.65);
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].name, 'EKMEK');
  assert.equal(r.items[0].qty, 2);
  assert.equal(r.items[0].unitPrice, 12.5);
  assert.equal(r.items[1].price, 34.9);
});

test('German receipt with comma decimals and tax letters', () => {
  const text = `
REWE Markt GmbH
Vollmilch 3,5% 1L      1,15 B
Butter 250g            2,29 B
Pfand                  0,25 A
SUMME           EUR    3,69
Geg. Bar        EUR    5,00
Datum: 02.12.2026`;
  const r = parseReceipt(text);
  assert.equal(r.total, 3.69);
  assert.deepEqual(r.items.map((i) => [i.name, i.price]), [['Vollmilch 3,5% 1L', 1.15], ['Butter 250g', 2.29], ['Pfand', 0.25]]);
  assert.equal(r.date, '2026-12-02');
});

test('similarity groups OCR variants and similar products', () => {
  assert.ok(similarity('MILK 2% 1GAL', 'MLK 2% 1GAL') > 0.6);
  assert.ok(similarity('Whole milk 1L', 'Milk semi skimmed 1L') >= 0.45);
  assert.ok(similarity('Bananas', 'Dish soap') < 0.3);
  assert.equal(normalizeName('Süt 1 L'), 'sut 1l');
});

test('OCR noise: colon as decimal point, but not on time lines', () => {
  const r = parseReceipt(`SHOP\nDate: 03/12/2026 14:22\nWHOLE MILK 1L        1:19\nTIME 10:45\nTOTAL 1.19`);
  assert.deepEqual(r.items.map((i) => [i.name, i.price]), [['WHOLE MILK 1L', 1.19]]);
});

test('two-line items: name, then qty x unit and total below', () => {
  const r = parseReceipt(`CITY SUPERSTORE
Date: 07/12/2026
Whole Milk 1L
2 x 1.15              2.30
Bananas loose
0.854 kg x 1.79/kg    1.53
Basmati Rice 1kg
l x 2.49              2.49
Toothpaste
                      2.20
TOTAL                 8.52
CARD                  8.52`);
  assert.deepEqual(r.items.map((i) => [i.name, i.qty, i.price]), [
    ['Whole Milk 1L', 2, 2.3], ['Bananas loose', 0.854, 1.53], ['Basmati Rice 1kg', 1, 2.49], ['Toothpaste', 1, 2.2]]);
  assert.equal(r.total, 8.52);
});

test('misread tax-rate codes are stripped from names', () => {
  const r = parseReceipt(`MARKET
EKMEK                  S1 *15,00
SUT 1 LT                %1 *38,50
2 AD X 22,75
YOGURT 500 GR           %1 #45,50
DETERJAN 3 KG          520 *219,00
TOPLAM                *318,00`);
  assert.deepEqual(r.items.map((i) => [i.name, i.qty, i.price]), [
    ['EKMEK', 1, 15], ['SUT 1 LT', 1, 38.5], ['YOGURT 500 GR', 2, 45.5], ['DETERJAN 3 KG', 1, 219]]);
});

test('junk characters from paper edges are ignored', () => {
  const r = parseReceipt(`| SHOP
ORG BANANAS              1.29 F      |
| GREEK YOGURT             1.25 F      |
BEYAZ PEYNIR            %1 *189,90   {
TOTAL                   192.44      |`);
  assert.deepEqual(r.items.map((i) => [i.name, i.price]), [['ORG BANANAS', 1.29], ['GREEK YOGURT', 1.25], ['BEYAZ PEYNIR', 189.9]]);
  assert.equal(r.total, 192.44);
});

test('more OCR misreads: tax letter as digit, %20 as 420, TOPKOV', () => {
  const r = parseReceipt(`SHOP
DISH SOAP                2.79 7
DETERJAN 3 KG        420 *219,00
“ TOPKOV                  «40,12 |
“TOPLAM             *221,79`);
  assert.deepEqual(r.items.map((i) => [i.name, i.price]), [['DISH SOAP', 2.79], ['DETERJAN 3 KG', 219]]);
  assert.equal(r.total, 221.79);
});
