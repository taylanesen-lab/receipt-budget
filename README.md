# Receipt Budget

A receipt-based budget tracker that works on **iPhone and Android** with no developer
account and no app store. It's an installable web app: you open it once in the browser,
add it to your home screen, and from then on it opens full-screen like a normal app.

- 📷 **Scan receipts.** Take a photo or pick one from your gallery. Items, quantities
  and prices are read automatically, and you can check or fix them before saving.
- 🧾 **History.** Every receipt and every item is saved on your device.
- 📈 **Price comparison.** See each product's price history, lowest/average/highest
  price, which store is cheapest, and ▲/▼ badges when a price changed since last time.
- 🔎 **Similar items.** Finds near-duplicates ("MILK 2% 1GAL" vs "MLK 2% 1GAL") and
  related products, and lets you **merge** them into one price history.
- 💰 **Budget.** Monthly spending vs. budget, last 6 months, by store, by category.
- 🔒 **Private.** No server and no account. Data stays in the browser's storage on
  your device. Back it up with Export (JSON) or export items as CSV for Excel/Sheets.

## Two ways to read receipts

| | On-device (default) | Claude AI (optional) |
|---|---|---|
| Cost | Free | Pay-per-use with your own API key |
| Works offline | Yes (after first use) | No |
| Accuracy | Good on clear receipts; expect some fixes | Much better on crumpled/faded receipts and abbreviations |
| Cleans names ("ORG BNLS CHKN" → "Organic boneless chicken") | No | Yes |
| Categories | You pick them | Automatic |

On-device OCR uses [Tesseract.js](https://github.com/naptha/tesseract.js). For the AI
reader, create an API key at <https://platform.claude.com> → **API keys**, then paste
it into **Settings**. You can choose the model there. Opus is the most accurate, and
Haiku is far cheaper and usually good enough for receipts. If the AI call fails, the
app falls back to on-device OCR automatically.

> The key is stored only on your device and sent only to `api.anthropic.com`. Don't
> share a build of this app with your key in it. Each user should enter their own.

## Put it on your phone and tablet

A web app must be served over **HTTPS** to be installable and to work offline.
The easiest free option is GitHub Pages.

### 1. Publish it (one time, ~5 minutes)

**Option A: GitHub Pages (free)**
1. Create a free account at <https://github.com> and a new **public** repository,
   e.g. `receipt-budget`.
2. Upload the contents of this folder (drag-and-drop on the repo page works:
   "Add file → Upload files"). Or from a terminal:
   ```bash
   git init && git add . && git commit -m "Receipt Budget"
   git branch -M main
   git remote add origin https://github.com/<you>/receipt-budget.git
   git push -u origin main
   ```
3. In the repo: **Settings → Pages → Build and deployment → Source: Deploy from a
   branch → `main` / `(root)` → Save**.
4. After a minute your app is live at `https://<you>.github.io/receipt-budget/`.

**Option B: Netlify Drop (free, no git)**. Go to <https://app.netlify.com/drop> and
drag this folder onto the page. You get an `https://….netlify.app` URL.

Your receipts are **not** uploaded anywhere. Only the app's code is hosted. Each
device keeps its own data.

### 2. Install on iPhone
1. Open the URL in **Safari** (it must be Safari).
2. Tap the **Share** button → **Add to Home Screen** → **Add**.
3. Open it from the home screen icon. The first time you scan, allow camera access.

### 3. Install on the Samsung tablet
1. Open the URL in **Chrome** (or Samsung Internet).
2. Chrome: menu ⋮ → **Add to Home screen → Install**.
   Samsung Internet: menu ☰ → **Add page to → Home screen**.

### Tips for good scans
- Flat receipt, good even light, no shadows; fill the frame with the receipt.
- For very long receipts, photograph them in two parts and save each part.
- Set your receipt language in **Settings → On-device OCR** (e.g. English + Turkish).
- Set the date format (day/month vs month/day) in Settings.

### Moving data between devices
Data isn't synced between the phone and the tablet. To move it, use
**Settings → Export backup** on one device and **Import backup** on the other.

## Development

No build step. It's plain HTML/CSS/JavaScript modules.

```bash
python3 -m http.server 8000     # then open http://localhost:8000
npm test                        # parser + matching unit tests (Node 18+)
python3 tools/make_icons.py     # regenerate icons
```

To test on your phone before publishing, run the server above and open
`http://<your-computer-ip>:8000` from the phone on the same Wi-Fi. Scanning works,
but "Add to Home Screen"/offline needs the HTTPS version.

When you change app files, bump `CACHE` in `sw.js` so installed apps pick up the
update.

| File | What it does |
|---|---|
| `js/app.js` | Screens, navigation, budget and price-comparison logic |
| `js/parser.js` | Turns OCR text into store / date / total / items (EN, TR, DE, FR, ES, NL keywords) |
| `js/ocr.js` | Image clean-up and Tesseract.js OCR |
| `js/ai.js` | Optional Claude vision reader with structured JSON output |
| `js/match.js` | Product name normalisation and fuzzy "similar item" matching |
| `js/db.js` | IndexedDB storage (receipts, photos, settings) |
| `sw.js`, `manifest.webmanifest` | Offline support and home-screen install |

## Later: a native app store app?

You don't need one to use this. If you later want App Store / Play Store
distribution, the parsing and matching logic can move to a React Native (Expo) app.
Expo's cloud builds work without a Mac, but publishing needs an Apple Developer
account ($99/yr) and a Google Play account ($25 one-time).
