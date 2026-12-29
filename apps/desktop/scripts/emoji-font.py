#!/usr/bin/env python3
"""Makes the two emoji fonts of the app from Google's Noto Emoji 3D. See src/fonts/README.md.

    emoji-font.py FOLDER_OF_PNG

It writes both fonts in src/fonts, and what they draw in e2e/support/emoji.txt. The drawings are data, never code: each PNG is read, made smaller and written again.
"""

import io
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

# The date inside the fonts, so that the same drawings always give the same bytes.
os.environ["SOURCE_DATE_EPOCH"] = "1798502400"

import imagequant  # noqa: E402
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString  # noqa: E402
from fontTools.fontBuilder import FontBuilder  # noqa: E402
from fontTools.pens.ttGlyphPen import TTGlyphPen  # noqa: E402
from fontTools.ttLib import TTFont, newTable  # noqa: E402
from fontTools.ttLib.scaleUpem import scale_upem  # noqa: E402
from fontTools.ttLib.tables.sbixGlyph import Glyph  # noqa: E402
from fontTools.ttLib.tables.sbixStrike import Strike  # noqa: E402
from fontTools.varLib.instancer import instantiateVariableFont  # noqa: E402
from PIL import Image  # noqa: E402

# A drawing is a third larger than the letters, and goes this far under their line. With these
# numbers the size that it is drawn for (72) is whole: FreeType rounds it, and the width with it.
UNITS = 1200
SIDE = 1600
UNDER = 360
# Sharp up to 48 px on a screen with two pixels in each.
PIXELS = 96
# Chosen well for each drawing, they show no bands. With 256 the font has 5 MB more.
COLORS = 96
# Both can stand after any emoji and change nothing in it here.
JOINER, EMOJI_STYLE = 0x200D, 0xFE0F
# These are letters by themselves and emoji only with something after them, as in 1️⃣ and ©️.
DIGITS = {ord(letter) for letter in "0123456789#*"}
SIGNS = {0xA9, 0xAE, 0x2122}


def drawing(path: Path) -> bytes:
    with Image.open(path) as image:
        small = image.convert("RGBA").resize((PIXELS, PIXELS), Image.Resampling.LANCZOS)
    few = imagequant.quantize_pil_image(small, dithering_level=0.0, max_colors=COLORS)
    output = io.BytesIO()
    few.save(output, "png", optimize=True)
    return output.getvalue()


def name_of(codes: tuple[int, ...]) -> str:
    return "u" + "_".join(f"{code:04X}" for code in codes)


def frame():
    """The outline of a drawing, which is never seen: it says where the drawing goes."""
    pen = TTGlyphPen(None)
    pen.moveTo((0, -UNDER))
    for point in ((SIDE, -UNDER), (SIDE, SIDE - UNDER), (0, SIDE - UNDER)):
        pen.lineTo(point)
    pen.closePath()
    return pen.glyph()


def build(family: str, drawings: dict, letters: dict, license: str, output: Path) -> None:
    """`letters` are outlines, with their widths, for what is a letter by itself."""
    codes = sorted({code for one in drawings for code in one} | {JOINER, EMOJI_STYLE})
    singles = {code: name_of((code,)) for code in codes}
    names = {one: name_of(one) for one in sorted(drawings)}
    # A sign is a letter by itself, so its drawing needs a name of its own.
    for code in SIGNS & set(codes):
        names[(code,)] += ".emoji"
    order = [".notdef", *singles.values()]
    order += [name for name in names.values() if name not in singles.values()]

    font = FontBuilder(UNITS, isTTF=True)
    font.setupGlyphOrder(order)
    # No table for the emoji style (cmap 14): with one, WebKit on macOS leaves every emoji that
    # has the style to Apple's font.
    font.setupCharacterMap(singles)
    empty = TTGlyphPen(None).glyph()
    drawn = set(names.values())
    outlines = {singles[code]: letters[code] for code in codes if code in letters}
    font.setupGlyf(
        {
            name: frame()
            if name in drawn
            else outlines[name][0]
            if name in outlines
            else empty
            for name in order
        }
    )
    font.setupHorizontalMetrics(
        {
            name: (SIDE, 0)
            if name in drawn
            else (outlines[name][1], font.font["glyf"][name].xMin)
            if name in outlines
            else (0, 0)
            for name in order
        }
    )
    font.setupHorizontalHeader(ascent=1140, descent=-300)
    font.setupNameTable(
        {
            "familyName": family,
            "styleName": "Regular",
            "uniqueFontIdentifier": f"{family} 1",
            "fullName": family,
            "psName": family.replace(" ", "") + "-Regular",
            "copyright": "Noto Emoji 3D, Copyright 2013 Google LLC, changed. "
            "Hanken Grotesk, Copyright 2021 The Hanken Grotesk Project Authors.",
            # Whole, so that it goes wherever the font goes.
            "licenseDescription": license,
            "licenseInfoURL": "https://openfontlicense.org",
        }
    )
    font.setupOS2(
        sTypoAscender=1140,
        sTypoDescender=-300,
        usWinAscent=1140,
        usWinDescent=300,
        # Anyone may put them in a document, as the license says.
        fsType=0,
    )
    font.setupPost()

    strike = Strike(ppem=PIXELS * UNITS // SIDE, resolution=72)
    pictures = {names[one]: data for one, data in drawings.items()}
    for name in order:
        if name in pictures:
            strike.glyphs[name] = Glyph(
                glyphName=name,
                graphicType="png ",
                imageData=pictures[name],
                originOffsetX=0,
                originOffsetY=0,
            )
        else:
            strike.glyphs[name] = Glyph(glyphName=name)
    table = newTable("sbix")
    table.version, table.flags, table.strikes = 1, 1, {strike.ppem: strike}
    font.font["sbix"] = table

    # What people send has the emoji style in some places and not in others.
    signs = [
        f"sub {singles[code]} {singles[EMOJI_STYLE]} by {names[(code,)]};"
        for code in sorted(SIGNS & set(codes))
    ]
    joined = [
        f"sub {' '.join(singles[code] for code in one)} by {names[one]};"
        for one in sorted(drawings, key=lambda one: (-len(one), one))
        if len(one) > 1
    ]
    features = "\n".join(
        [
            *(["lookup signs {", *signs, "} signs;"] if signs else []),
            f"lookup style {{ sub {singles[EMOJI_STYLE]} by NULL; }} style;",
            "lookup joined {",
            *joined,
            "} joined;",
            "feature ccmp {",
            *(["lookup signs;"] if signs else []),
            "lookup style;",
            "lookup joined;",
            "} ccmp;",
        ]
    )
    addOpenTypeFeaturesFromString(font.font, features)
    font.save(output)
    print(f"{output.name}: {len(drawings)} drawings, {output.stat().st_size} bytes")


def main() -> None:
    source = Path(sys.argv[1])
    app = Path(__file__).resolve().parent.parent
    fonts = app / "src/fonts"
    files = {
        tuple(int(code, 16) for code in path.stem.removeprefix("emoji_u").split("_")): path
        for path in sorted(source.glob("emoji_u*.png"))
    }
    # A digit alone is always a letter. The others are of no emoji: the box around a key, a
    # character for private use, and five with the color of the skin in the wrong place.
    left_out = {(0x20E3,), (0xFE82B,)} | {(code,) for code in DIGITS}
    left_out |= {(0x1F471, JOINER, 0x2640, tone) for tone in range(0x1F3FB, 0x1F400)}
    files = {one: path for one, path in files.items() if one not in left_out}
    with ProcessPoolExecutor() as pool:
        drawings = dict(zip(files, pool.map(drawing, files.values(), chunksize=16)))

    letters = TTFont(fonts / "hanken-grotesk.woff2")
    instantiateVariableFont(letters, {"wght": 400}, inplace=True)
    scale_upem(letters, UNITS)
    characters, glyphs = letters.getBestCmap(), letters.getGlyphSet()
    shapes = {}
    for code in DIGITS | SIGNS:
        pen = TTGlyphPen(None)
        glyphs[characters[code]].draw(pen)
        shapes[code] = (pen.glyph(), letters["hmtx"][characters[code]][0])

    keys = {one: data for one, data in drawings.items() if one[0] in DIGITS | SIGNS}
    rest = {one: data for one, data in drawings.items() if one not in keys}
    license = (fonts / "emoji.LICENSE.txt").read_text()
    build("App Emoji", rest, {}, license, fonts / "emoji.ttf")
    build("App Emoji Keys", keys, shapes, license, fonts / "emoji-keys.ttf")
    listed = "\n".join("".join(map(chr, one)) for one in sorted(drawings))
    (app / "e2e/support/emoji.txt").write_text(listed + "\n")


if __name__ == "__main__":
    main()
