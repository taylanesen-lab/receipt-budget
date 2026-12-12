"""Generate the app icons (run: python3 tools/make_icons.py)."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
TEAL = (15, 118, 110)
WHITE = (255, 255, 255)
INK = (15, 118, 110)


def draw(size, maskable=False):
    s = 4 * size  # supersample, then downscale for smooth edges
    img = Image.new("RGB", (s, s), TEAL)
    d = ImageDraw.Draw(img)
    pad = s * (0.24 if maskable else 0.18)
    x0, x1 = pad + s * 0.06, s - pad - s * 0.06
    y0, y1 = pad, s - pad
    # receipt paper with zig-zag bottom edge
    teeth = 6
    w = (x1 - x0) / teeth
    zig = [(x0, y0), (x1, y0), (x1, y1)]
    for i in range(teeth):
        zig.append((x1 - (i + 0.5) * w, y1 - w * 0.5))
        zig.append((x1 - (i + 1) * w, y1))
    d.polygon(zig, fill=WHITE)
    # text lines
    lh = (y1 - y0) / 9
    for i in range(4):
        y = y0 + lh * (1.3 + i * 1.3)
        d.rounded_rectangle([x0 + w * 0.6, y, x0 + (x1 - x0) * 0.55, y + lh * 0.45], radius=lh * 0.2, fill=(180, 200, 198))
        d.rounded_rectangle([x1 - w * 1.6, y, x1 - w * 0.6, y + lh * 0.45], radius=lh * 0.2, fill=(180, 200, 198))
    # total line
    y = y0 + lh * 6.6
    d.rounded_rectangle([x0 + w * 0.6, y, x1 - w * 0.6, y + lh * 0.6], radius=lh * 0.25, fill=INK)
    return img.resize((size, size), Image.LANCZOS)


OUT.mkdir(exist_ok=True)
draw(180).save(OUT / "icon-180.png")
draw(192).save(OUT / "icon-192.png")
draw(512).save(OUT / "icon-512.png")
draw(512, maskable=True).save(OUT / "icon-maskable-512.png")
print("icons written to", OUT)
