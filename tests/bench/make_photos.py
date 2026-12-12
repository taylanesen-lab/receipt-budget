"""Generate realistic "phone photo" receipts for the OCR benchmark.

Each receipt is rendered like thermal paper (greyish text, slight blur), placed on a
textured background, rotated, perspective-warped and shaded, at phone resolution.
Writes <name>.jpg and <name>.json (expected items) next to this script.
Run: python3 tests/bench/make_photos.py
"""
import json, random, glob
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = Path(__file__).resolve().parent
random.seed(7)
MONO = sorted(glob.glob('/usr/share/fonts/**/DejaVuSansMono.ttf', recursive=True) + glob.glob('/usr/share/fonts/**/LiberationMono-Regular.ttf', recursive=True))[0]

RECEIPTS = {
  'us_grocery': dict(lines=[
    '      SAVE MORE FOODS', '   1450 Pine Ave, Austin', '  Tel (512) 555-0188', '11/29/2026 06:14 PM  #0042', '',
    'ORG BANANAS              1.29 F', 'MILK 2% 1GAL             4.49 F', 'EGGS LARGE 12CT          3.99 F',
    'SOURDOUGH LOAF           5.99 F', 'CHEDDAR SHARP 8OZ        3.79 F', 'GREEK YOGURT             1.25 F',
    'PAPER TOWELS 6PK         8.99 T', 'DISH SOAP                2.79 T', '',
    'SUBTOTAL                32.58', 'TAX                       0.94', 'TOTAL                    33.52',
    'VISA ****1234           33.52', '   THANK YOU FOR SHOPPING'],
    items=[['ORG BANANAS', 1.29], ['MILK 2% 1GAL', 4.49], ['EGGS LARGE 12CT', 3.99], ['SOURDOUGH LOAF', 5.99],
           ['CHEDDAR SHARP 8OZ', 3.79], ['GREEK YOGURT', 1.25], ['PAPER TOWELS 6PK', 8.99], ['DISH SOAP', 2.79]],
    total=33.52, date='2026-11-29', dateOrder='MDY'),
  'tr_market': dict(lines=[
    '       ANKARA GIDA MARKET', '    CANKAYA / ANKARA', 'TARIH: 05.12.2026   SAAT: 19:42', 'FIS NO: 0187', '',
    'EKMEK                  %1  *15,00', 'SUT 1 LT                %1  *38,50', '2 AD X 22,75',
    'YOGURT 500 GR           %1  *45,50', 'DOMATES                 %1  *32,40', 'BEYAZ PEYNIR            %1 *189,90',
    'DETERJAN 3 KG          %20 *219,00', '',
    'TOPKDV                      *40,12', 'TOPLAM                     *540,30', 'KREDI KARTI                *540,30'],
    items=[['EKMEK', 15.0], ['SUT 1 LT', 38.5], ['YOGURT 500 GR', 45.5], ['DOMATES', 32.4], ['BEYAZ PEYNIR', 189.9], ['DETERJAN 3 KG', 219.0]],
    total=540.30, date='2026-12-05', dateOrder='DMY'),
  'two_line_items': dict(lines=[
    '        CITY SUPERSTORE', '      Date: 07/12/2026', '',
    'Whole Milk 1L', '   2 x 1.15              2.30', 'Bananas loose', '   0.854 kg x 1.79/kg    1.53',
    'Basmati Rice 1kg', '   1 x 2.49              2.49', 'Orange Juice 1L', '   1 x 1.89              1.89',
    'Toothpaste', '   1 x 2.20              2.20', '', 'TOTAL                   10.41', 'CARD                    10.41'],
    items=[['Whole Milk 1L', 2.30], ['Bananas loose', 1.53], ['Basmati Rice 1kg', 2.49], ['Orange Juice 1L', 1.89], ['Toothpaste', 2.20]],
    total=10.41, date='2026-12-07', dateOrder='DMY'),
}


def render_receipt(lines, font_px=34):
    f = ImageFont.truetype(MONO, font_px)
    w = int(font_px * 0.62 * 34) + 60
    h = 60 + len(lines) * int(font_px * 1.35) + 40
    paper = Image.new('L', (w, h), 246)
    d = ImageDraw.Draw(paper)
    for i, l in enumerate(lines):
        ink = random.randint(55, 95)  # faded thermal print
        d.text((30, 40 + i * int(font_px * 1.35)), l, fill=ink, font=f)
    paper = paper.filter(ImageFilter.GaussianBlur(0.9))
    return paper


def photo(paper, angle, scale, shade, bg_dark, blur=0.6, quality=85):
    W, H = 3024, 4032  # 12MP phone photo, portrait
    bg = Image.effect_noise((W, H), 25).point(lambda v: bg_dark + v // 4)
    p = paper.resize((int(paper.width * scale), int(paper.height * scale)), Image.BICUBIC)
    p = p.convert('RGBA').rotate(angle, expand=True, resample=Image.BICUBIC)
    x, y = (W - p.width) // 2 + random.randint(-150, 150), (H - p.height) // 2 + random.randint(-150, 150)
    canvas = bg.convert('RGBA')
    canvas.alpha_composite(p, (max(0, x), max(0, y)))
    img = canvas.convert('L')
    # shadow / uneven light: darker towards one corner
    grad = Image.linear_gradient('L').resize((W, H)).rotate(35, expand=False)
    img = Image.composite(img, img.point(lambda v: int(v * (1 - shade))), grad)
    # mild perspective (keystone)
    k = random.uniform(0.02, 0.05)
    img = img.transform((W, H), Image.PERSPECTIVE, (1, k / 3, -k * W / 6, 0, 1, 0, 0, k / H / 3, 1), Image.BICUBIC)
    img = Image.merge('RGB', [img.point(lambda v: min(255, v + 6)), img, img.point(lambda v: max(0, v - 8))])
    return img.filter(ImageFilter.GaussianBlur(blur))


for name, r in RECEIPTS.items():
    paper = render_receipt(r['lines'])
    variants = {
        'easy': dict(angle=1.0, scale=1.6, shade=0.1, bg_dark=140),
        'hard': dict(angle=-4.0, scale=1.15, shade=0.45, bg_dark=60),
        # far away, tilted, blurry, deep shadow, heavy JPEG: like a quick handheld snap
        'extreme': dict(angle=6.5, scale=0.75, shade=0.6, bg_dark=150, blur=1.4),
    }
    for variant, v in variants.items():
        img = photo(paper, **v)
        img.save(OUT / f'{name}_{variant}.jpg', quality=70 if variant == 'extreme' else 85)
        json.dump({k: r[k] for k in ('items', 'total', 'date', 'dateOrder')}, open(OUT / f'{name}_{variant}.json', 'w'), indent=1)
print('written to', OUT)
