"""Builds the site's images from the studio logo sources in the Thornbound repo.

    python tools/make_assets.py <Thornbound>/ArtSource/ui/UI-STUDIO-LOGO-01

Writes into assets/:
  monkey.png, wordmark.png          black ink on transparent (fallback images)
  monkey_vessel.png                 R = line ink, G = inside of the outline (the liquid's vessel),
                                    B = distance from the vessel wall (0..1); padded to 1024x1024
  wordmark_vessel.png               R = letter ink, G = letter ink, B = distance from the stroke edge;
                                    padded to 2048x256
  favicon-32.png, favicon-192.png, apple-touch-icon.png, og.png; ../favicon.ico (16, 32, 48)
Needs Pillow, NumPy and SciPy.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

SRC = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / 'assets'
OUT.mkdir(exist_ok=True)
ST = ndi.generate_binary_structure(2, 1)


def ink_of(path):
    a = np.array(Image.open(path).convert('RGBA')).astype(float)
    lum = (a[..., 0] * .299 + a[..., 1] * .587 + a[..., 2] * .114) / 255
    return np.clip((1 - lum - 0.04) / 0.9, 0, 1) * (a[..., 3] / 255)


def crop(ink, margin):
    ys, xs = np.where(ink > 0.02)
    return ink[max(ys.min() - margin, 0):ys.max() + margin, max(xs.min() - margin, 0):xs.max() + margin]


def resize(arr, size):
    im = Image.fromarray((np.clip(arr, 0, 1) * 255).round().astype(np.uint8), 'L')
    im.thumbnail(size, Image.LANCZOS)
    return np.array(im) / 255.0


def save_ink(ink, path):
    rgba = np.zeros(ink.shape + (4,), np.uint8)
    rgba[..., :3] = 10
    rgba[..., 3] = (ink * 255).round()
    Image.fromarray(rgba, 'RGBA').save(path, optimize=True)


def save_vessel(channels, pad_to, path):
    h, w = channels[0].shape
    out = np.zeros((pad_to[1], pad_to[0], 4), np.uint8)
    out[..., 3] = 255
    for i, c in enumerate(channels):
        out[:h, :w, i] = (np.clip(c, 0, 1) * 255).round()
    Image.fromarray(out, 'RGBA').save(path, optimize=True)
    print(path.name, (w, h), 'in', pad_to)


def monkey_fill(ink):
    """The inside of the monkey's outline: close small gaps, flood from outside, then fix the open neck."""
    solid = ink > 0.25
    H, W = solid.shape
    r = 18
    closed = ndi.binary_dilation(solid, ST, iterations=r)
    bottom = solid.any(1).nonzero()[0].max()
    closed[bottom - 6:bottom + 1, 446:] = True                     # the neck is open at the bottom
    closed[:, W - 4:] |= (np.arange(H)[:, None] > 700)             # the shoulder runs off the right edge
    lab, _ = ndi.label(~closed)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    fill = ndi.binary_erosion(~np.isin(lab, list(border)), ST, iterations=r, border_value=1)
    fill = ndi.binary_opening(fill, iterations=3)
    # The pocket between the neck strokes: fill each row from the left neck stroke across.
    for y in range(720, bottom + 1):
        xs = solid[y, 380:].nonzero()[0]
        fx = fill[y].nonzero()[0]
        if len(xs) and len(fx):
            fill[y, 380 + xs.min():fx.max()] = True
    return ndi.binary_opening(fill, iterations=2)


# Monkey: 1024 tall, line ink + vessel.
# (The pixel positions in monkey_fill are for this 1024-tall size.)
m_ink = resize(crop(ink_of(SRC / 'simian_shelter_monkey_source.png'), 24), (1024, 1024))
fill = monkey_fill(m_ink)
m_fill = ndi.gaussian_filter(fill.astype(float), 1.5)
m_dist = np.clip(ndi.distance_transform_edt(fill) / 60.0, 0, 1)
save_ink(m_ink, OUT / 'monkey.png')
save_vessel([m_ink, m_fill, m_dist], (1024, 1024), OUT / 'monkey_vessel.png')

# Wordmark: the hand lettering from the lockup.
lock = ink_of(SRC / 'simian_shelter_lockup_source.webp')
word = crop(lock[780:1010], 12)
word_dist = ndi.distance_transform_edt(word > 0.4)
w_ink = resize(word, (1600, 400))
w_dist = resize(np.clip(word_dist / 10.0, 0, 1), w_ink.shape[::-1])
save_ink(w_ink, OUT / 'wordmark.png')
save_vessel([w_ink, w_ink, w_dist], (2048, 256), OUT / 'wordmark_vessel.png')

# Favicon: a black silhouette of the monkey's head on transparent, with a thin white edge
# so it still shows on dark tabs. Line detail turns to mush at tab size; the shape does not.
def head_silhouette(ink, fill):
    H, W = ink.shape
    solid = ink > 0.25
    sil = ndi.binary_dilation(solid, iterations=16)
    sil = ndi.binary_fill_holes(sil | (fill > 0.5))
    sil = ndi.binary_erosion(sil, iterations=12)
    yy, xx = np.mgrid[:H, :W]
    sil &= yy < 760                                   # drop the neck sketch below the chin
    lab, n = ndi.label(sil)
    sil = lab == (np.argmax(ndi.sum(sil, lab, range(1, n + 1))) + 1)
    sil = ndi.binary_fill_holes(ndi.binary_opening(sil, iterations=6))
    sil &= yy < 760 - np.clip(xx - 260, 0, None) * 0.1  # follow the jaw up toward the right ear
    sil = ndi.binary_opening(sil, iterations=4)
    ys, xs = np.where(sil)                              # centre it in a square
    s = int(max(ys.max() - ys.min(), xs.max() - xs.min()) * 1.06)
    cy, cx = (ys.min() + ys.max()) // 2, (xs.min() + xs.max()) // 2
    out = np.zeros((s, s), bool)
    y0, x0 = cy - s // 2, cx - s // 2
    sy, sx = max(0, y0), max(0, x0)
    blk = sil[sy:y0 + s, sx:x0 + s]
    out[sy - y0:sy - y0 + blk.shape[0], sx - x0:sx - x0 + blk.shape[1]] = blk
    return out


def box(mask, n):
    im = Image.fromarray((mask * 255).astype(np.uint8), 'L')
    return np.array(im.resize((n, n), Image.BOX)) / 255.0


def silhouette_icon(sil, n, paper=False):
    s = sil.shape[0]
    a = box(sil.astype(float), n)
    edge = np.clip(box(ndi.binary_dilation(sil, iterations=max(1, s // n)).astype(float), n) * 1.3, 0, 1)
    rgba = np.zeros((n, n, 4))
    rgba[..., :3] = (1 - a[..., None]) + a[..., None] * 0.04
    rgba[..., 3] = 1.0 if paper else np.maximum(a, edge * 0.9)
    return Image.fromarray((rgba * 255).round().astype(np.uint8), 'RGBA')


sil = head_silhouette(m_ink, m_fill)
icons = {n: silhouette_icon(sil, n) for n in (16, 32, 48, 192)}
icons[48].save(OUT.parent / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)],
               append_images=[icons[16], icons[32]])
icons[32].save(OUT / 'favicon-32.png', optimize=True)
icons[192].save(OUT / 'favicon-192.png', optimize=True)
# iOS fills transparency with black, so the home-screen icon sits on paper with some margin.
touch = Image.new('RGBA', (180, 180), (255, 255, 255, 255))
touch.alpha_composite(silhouette_icon(sil, 132), (24, 24))
touch.convert('RGB').save(OUT / 'apple-touch-icon.png', optimize=True)
m_img = Image.open(OUT / 'monkey.png')

# Share card.
og = Image.new('RGBA', (1200, 630), (255, 255, 255, 255))
mm = m_img.copy(); mm.thumbnail((420, 420), Image.LANCZOS)
og.alpha_composite(mm, ((1200 - mm.width) // 2, 40))
wm = Image.open(OUT / 'wordmark.png'); wm.thumbnail((620, 200), Image.LANCZOS)
og.alpha_composite(wm, ((1200 - wm.width) // 2, 40 + mm.height + 40))
og.convert('RGB').save(OUT / 'og.png', optimize=True)
print('done')
