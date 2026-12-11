"""Generate Android launcher icons and splash screens from src/assets/icon.png (needs Pillow).
Run from anywhere:  python3 mobile/scripts/make-icons.py
"""
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
RES = os.path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'res')
SRC = Image.open(os.path.join(ROOT, 'src', 'assets', 'icon.png')).convert('RGBA')
BG = (255, 255, 255, 255)
SPLASH_BG = (23, 34, 59, 255)  # app sidebar colour

DENSITIES = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}


def placed(size, scale, bg):
    canvas = Image.new('RGBA', (size, size), bg)
    side = int(size * scale)
    logo = SRC.resize((side, side), Image.LANCZOS)
    canvas.alpha_composite(logo, ((size - side) // 2, (size - side) // 2))
    return canvas


def round_mask(img):
    mask = Image.new('L', img.size, 0)
    from PIL import ImageDraw
    ImageDraw.Draw(mask).ellipse((0, 0, img.size[0] - 1, img.size[1] - 1), fill=255)
    out = Image.new('RGBA', img.size, (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


for name, k in DENSITIES.items():
    d = os.path.join(RES, f'mipmap-{name}')
    os.makedirs(d, exist_ok=True)
    legacy = int(48 * k)
    placed(legacy, 0.78, BG).save(os.path.join(d, 'ic_launcher.png'))
    round_mask(placed(legacy, 0.66, BG)).save(os.path.join(d, 'ic_launcher_round.png'))
    # Adaptive icon foreground: 108dp canvas, content inside the 66dp safe circle.
    fg = int(108 * k)
    placed(fg, 0.56, (0, 0, 0, 0)).save(os.path.join(d, 'ic_launcher_foreground.png'))

# Splash screens (Capacitor template names), logo centred on the brand colour.
for folder in os.listdir(RES):
    path = os.path.join(RES, folder, 'splash.png')
    if not os.path.exists(path):
        continue
    w, h = Image.open(path).size
    canvas = Image.new('RGBA', (w, h), SPLASH_BG)
    side = int(min(w, h) * 0.32)
    logo = SRC.resize((side, side), Image.LANCZOS)
    canvas.alpha_composite(logo, ((w - side) // 2, (h - side) // 2))
    canvas.convert('RGB').save(path)

print('icons + splash written to', RES)
