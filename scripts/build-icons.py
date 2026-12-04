"""Build the app and tray icons from the artwork in assets/source/.

    python scripts/build-icons.py      (needs Pillow: pip install pillow)

Source art is black line work on white, all three drawn on the same circle:
  logo.png     full face: app icon, popover logo, tray while awake (listening)
  active.png   one eye:   tray while activated (asleep, waiting for a wake word)
  dormant.png  empty:     tray while off

Outputs, in assets/:
  icon.png                     512 px app icon (white disc, transparent outside)
  logo.png                     128 px popover logo (lines thickened a little)
  tray-<state>[@2x].png        Windows/Linux tray: white disc + black lines,
                               readable on dark and light taskbars alike
  tray-<state>Template[@2x].png  macOS menu bar: black lines on transparent,
                               tinted by macOS for light/dark menu bars
Tray sizes are 16 px and 32 px (@2x). The line work is thickened before
shrinking, or the hairline strokes would vanish at 16 px.
"""

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "source"
OUT = ROOT / "assets"

STATES = {"awake": "logo", "activated": "active", "off": "dormant"}

# Thicken the source strokes (~30 px at 1254 px) so they come out at roughly
# this many pixels wide once shrunk to the target size.
TARGET_STROKE = {16: 1.1, 32: 1.7, 128: 3.5, 512: 0}


def load(name):
    """Ink mask (255 = black line work), cropped square around the circle."""
    gray = Image.open(SRC / f"{name}.png").convert("L")
    ink = ImageChops.invert(gray).point(lambda v: 255 if v > 96 else int(v * 255 / 96))
    left, top, right, bottom = ink.point(lambda v: 255 if v > 128 else 0).getbbox()
    side = max(right - left, bottom - top)
    cx, cy = (left + right) // 2, (top + bottom) // 2
    pad = side // 8  # room for thickened strokes to grow outward
    half = side // 2 + pad
    return ink.crop((cx - half, cy - half, cx + half, cy + half)), pad


def disc_mask(ink):
    """255 inside (and on) the outer ring: everything not reachable from a corner."""
    solid = ink.point(lambda v: 255 if v > 64 else 0)
    ImageDraw.floodfill(solid, (0, 0), 128)
    return solid.point(lambda v: 0 if v == 128 else 255)


def thicken(mask, size):
    stroke = TARGET_STROKE[size]
    if not stroke:
        return mask
    want = stroke * mask.width / size  # stroke width wanted at source scale
    grow = int(max(0, want - 30) / 2)  # MaxFilter grows each side by (n-1)/2
    if grow < 1:
        return mask
    # Large MaxFilters are slow; repeat a small one instead.
    for _ in range(grow // 3):
        mask = mask.filter(ImageFilter.MaxFilter(7))
    if grow % 3:
        mask = mask.filter(ImageFilter.MaxFilter(2 * (grow % 3) + 1))
    return mask


def crop_pad(img, pad, size, keep_margin):
    """Trim the padding, leaving `keep_margin` (fraction) so thick rings fit."""
    margin = int(pad * (1 - keep_margin))
    return img.crop((margin, margin, img.width - margin, img.height - margin))


def render(name, size):
    ink, pad = load(name)
    thick = thicken(ink, size)
    disc = thicken(disc_mask(ink), size)
    # Keep just enough padding for the grown ring.
    grown = (TARGET_STROKE[size] * ink.width / size - 30) / 2 if TARGET_STROKE[size] else 0
    keep = min(1, max(0, grown + 4) / pad)
    thick, disc = crop_pad(thick, pad, size, keep), crop_pad(disc, pad, size, keep)

    lines = thick.resize((size, size), Image.LANCZOS)
    fill = disc.resize((size, size), Image.LANCZOS)

    colored = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    white = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    black = Image.new("RGBA", (size, size), (0, 0, 0, 255))
    colored = Image.composite(white, colored, fill)
    colored = Image.composite(black, colored, lines)

    template = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    template.putalpha(lines)
    return colored, template


def main():
    for state, name in STATES.items():
        for size, suffix in ((16, ""), (32, "@2x")):
            colored, template = render(name, size)
            colored.save(OUT / f"tray-{state}{suffix}.png", optimize=True)
            template.save(OUT / f"tray-{state}Template{suffix}.png", optimize=True)
    render("logo", 512)[0].save(OUT / "icon.png", optimize=True)
    render("logo", 128)[0].save(OUT / "logo.png", optimize=True)
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
