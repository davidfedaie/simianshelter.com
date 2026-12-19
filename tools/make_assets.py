"""Builds the site's images from the studio logo sources in the Thornbound repo.

    python tools/make_assets.py <Thornbound>/ArtSource/ui/UI-STUDIO-LOGO-01

Writes into assets/:
  monkey.png, wordmark.png          black ink on transparent (fallback images)
  monkey_vessel.png                 R = line ink, G = inside of the outline (the liquid's vessel),
                                    B = distance from the vessel wall (0..1); padded to 1024x1024
  wordmark_vessel.png               R = letter ink, G = letter ink, B = distance from the stroke edge;
                                    padded to 2048x256
  favicon.png, og.png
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

# Favicon: the monkey on a white disc.
m_img = Image.open(OUT / 'monkey.png')
s = 256
ico = Image.new('RGBA', (s, s), (0, 0, 0, 0))
ImageDraw.Draw(ico).ellipse((0, 0, s - 1, s - 1), fill=(255, 255, 255, 255))
mm = m_img.copy(); mm.thumbnail((int(s * 0.8), int(s * 0.8)), Image.LANCZOS)
ico.alpha_composite(mm, ((s - mm.width) // 2, (s - mm.height) // 2))
ico.resize((64, 64), Image.LANCZOS).save(OUT / 'favicon.png', optimize=True)

# Share card.
og = Image.new('RGBA', (1200, 630), (255, 255, 255, 255))
mm = m_img.copy(); mm.thumbnail((420, 420), Image.LANCZOS)
og.alpha_composite(mm, ((1200 - mm.width) // 2, 40))
wm = Image.open(OUT / 'wordmark.png'); wm.thumbnail((620, 200), Image.LANCZOS)
og.alpha_composite(wm, ((1200 - wm.width) // 2, 40 + mm.height + 40))
og.convert('RGB').save(OUT / 'og.png', optimize=True)
print('done')
