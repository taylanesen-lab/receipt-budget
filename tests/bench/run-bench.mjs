// Headless benchmark runner. Needs: npm i -D puppeteer-core, a local server on :8765, Chromium.
// Usage: node tests/bench/run-bench.mjs [cases] [--verbose]
import puppeteer from 'puppeteer-core';
const cases = process.argv.find((a, i) => i > 1 && !a.startsWith('--')) || '';
const verbose = process.argv.includes('--verbose');
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/snap/bin/chromium', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
const dump = process.argv.find((a) => a.startsWith('--dump='))?.slice(7);
const qs = new URLSearchParams();
if (cases) qs.set('cases', cases);
if (dump) qs.set('dump', '1');
await page.goto(`http://localhost:8765/tests/bench/bench.html?${qs}`);
await page.waitForFunction(() => window.__results, { timeout: 600000 });
const res = await page.evaluate(() => window.__results);
let F = 0, P = 0, E = 0, X = 0;
if (dump) {
  const fs = await import('node:fs');
  for (const r of res) if (r.png) fs.writeFileSync(`${dump}/${r.name}.png`, Buffer.from(r.png.split(',')[1], 'base64'));
}
for (const r of res) {
  F += r.found; P += r.priceOk; E += r.expected; X += r.extra;
  console.log(`${r.name.padEnd(22)} ${JSON.stringify(r.info)}\n${''.padEnd(22)} items ${r.found}/${r.expected}  prices ${r.priceOk}/${r.expected}  extra ${r.extra}  total ${r.totalOk ? '✓' : '✗'}  date ${r.dateOk ? '✓' : '✗'}  ${r.secs}s`);
  if (verbose) console.log('  TEXT:\n    ' + r.text.trim().split('\n').join('\n    ') + '\n  ITEMS:\n    ' + r.items.join('\n    '));
}
console.log(`TOTAL items ${F}/${E}  correct prices ${P}/${E}  extra (wrong) items ${X}`);
await browser.close();
