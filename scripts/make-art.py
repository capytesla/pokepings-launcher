"""Rebuilds build/icon.ico, the installer bitmaps and the portable splash from build/logo-source.png.

Only needed when the logo changes; the results are committed.
Needs Python 3 with Pillow:  python scripts/make-art.py
"""
from io import BytesIO
from pathlib import Path
import struct

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / 'build'
FONTS = ROOT / 'src/renderer/shared/fonts'

# From src/renderer/shared/tokens.css
BG, TEXT, MUTED, PURPLE, LAVENDER = '#0b0915', '#f3f1fa', '#a8a3bd', '#6b45f5', '#a9a5f6'

logo = Image.open(BUILD / 'logo-source.png').convert('RGBA')


def square(image):
    side = max(image.size)
    out = Image.new('RGBA', (side, side))
    out.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    return out


def resize(image, size):
    # Premultiplied alpha, so transparent edges do not pick up a dark fringe.
    return image.convert('RGBa').resize(size, Image.LANCZOS).convert('RGBA')


def icon(size):
    if size >= 40:
        return resize(square(logo), (size, size))
    # Small sizes drop the wing tips so the ball and its orb stay readable.
    small = resize(square(logo.crop((round(logo.width * .13), round(logo.height * .04), logo.width, logo.height))), (size, size))
    rgb = small.convert('RGB').filter(ImageFilter.UnsharpMask(0.6, 60, 0))
    rgb.putalpha(small.getchannel('A'))
    return rgb


def write_ico(path, sizes):
    frames = []
    for size in sizes:
        data = BytesIO()
        image = icon(size)
        if size == 256:
            image.save(data, 'PNG', optimize=True)
            frames.append(data.getvalue())
        else:
            # Classic bitmap frames: some Windows dialogs and NSIS cannot read small PNG frames.
            pixels = image.tobytes('raw', 'BGRA', 0, -1)
            row = (size + 31) // 32 * 4
            mask = bytearray(row * size)
            alpha = image.getchannel('A').load()
            for y in range(size):
                for x in range(size):
                    if alpha[x, size - 1 - y] == 0:
                        mask[y * row + x // 8] |= 0x80 >> (x % 8)
            header = struct.pack('<IiiHHIIiiII', 40, size, size * 2, 1, 32, 0, len(pixels) + len(mask), 0, 0, 0, 0)
            frames.append(header + pixels + bytes(mask))
    offset = 6 + 16 * len(sizes)
    out = struct.pack('<HHH', 0, 1, len(sizes))
    for size, frame in zip(sizes, frames):
        out += struct.pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32, len(frame), offset)
        offset += len(frame)
    path.write_bytes(out + b''.join(frames))


def wordmark(draw, x, y, size, first, second, centred=False):
    font = ImageFont.truetype(str(FONTS / 'outfit-wordmark.woff2'), size)
    split = draw.textlength('Poke', font)
    if centred:
        x -= (split + draw.textlength('Pings', font)) / 2
    draw.text((x, y), 'Poke', font=font, fill=first, anchor='ls')
    draw.text((x + split, y), 'Pings', font=font, fill=second, anchor='ls')


def paste_logo(canvas, width, x, y):
    image = resize(logo, (width, round(width * logo.height / logo.width)))
    canvas.paste(image, (x, y), image)


def sidebar():
    # 164 x 314 is the size NSIS draws at 100 % scaling. Drawn larger, then reduced, for smooth edges.
    scale = 4
    size = (164 * scale, 314 * scale)
    canvas = Image.new('RGB', size, BG)
    glow = Image.new('L', size)
    draw = ImageDraw.Draw(glow)
    draw.ellipse([v * scale for v in (70, -90, 250, 60)], fill=150)
    draw.ellipse([v * scale for v in (-80, 270, 100, 400)], fill=170)
    glow = glow.filter(ImageFilter.GaussianBlur(34 * scale))
    canvas.paste(PURPLE, (0, 0), glow)
    # The banner's ring, cut off by the bottom corner.
    ring = Image.new('L', size)
    ImageDraw.Draw(ring).ellipse([v * scale for v in (78, 248, 228, 398)], outline=170, width=15 * scale)
    canvas.paste(PURPLE, (0, 0), ring)
    canvas = canvas.resize((164, 314), Image.LANCZOS)
    draw = ImageDraw.Draw(canvas)
    paste_logo(canvas, 104, 28, 72)
    wordmark(draw, 82, 200, 25, TEXT, LAVENDER, centred=True)
    font = ImageFont.truetype(str(FONTS / 'plus-jakarta-sans.woff2'), 12)
    font.set_variation_by_axes([500])
    draw.text((82, 220), 'Launcher', font=font, fill=MUTED, anchor='ms')
    return canvas


def header():
    # Sits on the white strip at the top of the installer pages.
    canvas = Image.new('RGB', (150, 57), '#ffffff')
    paste_logo(canvas, 40, 10, 11)
    wordmark(ImageDraw.Draw(canvas), 56, 35, 19, BG, PURPLE)
    return canvas


def splash():
    # Shown by the portable EXE while it unpacks, which takes a few seconds.
    canvas = Image.new('RGB', (420, 180), BG)
    draw = ImageDraw.Draw(canvas)
    paste_logo(canvas, 72, 40, 58)
    wordmark(draw, 132, 92, 30, TEXT, LAVENDER)
    font = ImageFont.truetype(str(FONTS / 'plus-jakarta-sans.woff2'), 13)
    font.set_variation_by_axes([500])
    draw.text((133, 116), 'Starting the launcher', font=font, fill=MUTED, anchor='ls')
    draw.rectangle((0, 0, 419, 179), outline='#241f37')
    return canvas


if __name__ == '__main__':
    write_ico(BUILD / 'icon.ico', [16, 20, 24, 32, 40, 48, 64, 128, 256])
    sidebar().save(BUILD / 'installerSidebar.bmp')
    header().save(BUILD / 'installerHeader.bmp')
    splash().save(BUILD / 'portableSplash.bmp')
