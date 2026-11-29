#!/usr/bin/env python3
"""Regenerate the tiny original OpenType/CFF and CFF2 test fixtures.

The outlines are zDeck's own simple geometric paths (a notdef box, a blank
space, a filled triangle used for "A", and a hollow triangle), covered by the
repository's root MIT license. No third-party font outlines are copied.

FontTools is a build-time-only fixture tool, never a project dependency. It is
not installed globally; install the exact version into a throwaway directory:

    python3 -m pip install --target /tmp/zdeck-font-fixture-tools fonttools==4.69.1
    PYTHONPATH=/tmp/zdeck-font-fixture-tools python3 scripts/generate-theme-font-fixtures.py

Output is deterministic: fixed head.created/modified, stable glyph order and
fixed names produce byte-identical files on every run.
"""
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen

OUT = Path(__file__).resolve().parents[1] / "crates/zdeck-plugin-host/src/theme_font_fixtures"

# 2026-01-01T00:00:00Z as seconds since the 1904-01-01 OpenType epoch.
FIXED_TIMESTAMP = 3851884800

GLYPHS = [".notdef", "space", "A", "triangle"]
ADVANCES = {".notdef": 600, "space": 600, "A": 600, "triangle": 700}
CMAP = {0x20: "space", 0x41: "A", 0x25B3: "triangle"}

NAMES = {
    "familyName": "zDeck Test Outline",
    "styleName": "Regular",
    "uniqueFontIdentifier": "zDeck Test Outline Regular 1.000",
    "fullName": "zDeck Test Outline Regular",
    "version": "Version 1.000",
    "psName": "zDeckTestOutline-Regular",
    "copyright": "Original test outlines generated for zDeck; MIT licensed.",
    "description": "Minimal synthetic CFF/CFF2 fixture for zDeck font boundary tests.",
}


def outline(pen, name):
    """Draw one original glyph. Coordinates are in a 1000 unit em."""
    if name == "space":
        return
    pen.moveTo((100, -20))
    if name == ".notdef":
        pen.lineTo((100, 720))
        pen.lineTo((500, 720))
        pen.lineTo((500, -20))
        pen.closePath()
        # Reversed inner contour makes the box hollow.
        pen.moveTo((160, 40))
        pen.lineTo((440, 40))
        pen.lineTo((440, 660))
        pen.lineTo((160, 660))
        pen.closePath()
    elif name == "A":
        pen.lineTo((300, 700))
        pen.lineTo((540, -20))
        pen.closePath()
    elif name == "triangle":
        pen.lineTo((350, 700))
        pen.lineTo((600, -20))
        pen.closePath()
        # Reversed inner triangle leaves an outline.
        pen.moveTo((160, 20))
        pen.lineTo((540, 20))
        pen.lineTo((350, 570))
        pen.closePath()
    else:
        raise ValueError(name)


def charstrings(cff2):
    glyphs = {}
    for name in GLYPHS:
        # CFF2 stores advance widths in hmtx only.
        pen = T2CharStringPen(None if cff2 else ADVANCES[name], None, CFF2=cff2)
        outline(pen, name)
        glyphs[name] = pen.getCharString()
    return glyphs


def build(cff2, path):
    fb = FontBuilder(1000, isTTF=False)
    fb.setupGlyphOrder(GLYPHS)
    fb.setupCharacterMap(CMAP)
    if cff2:
        fb.setupCFF2(charstrings(True))
        fb.font.sfntVersion = "OTTO"
    else:
        fb.setupCFF(
            NAMES["psName"],
            {"FullName": NAMES["fullName"], "FamilyName": NAMES["familyName"], "Weight": "Regular"},
            charstrings(False),
            {},
        )
    fb.setupHorizontalMetrics({name: (ADVANCES[name], 60) for name in GLYPHS})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable(NAMES)
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    fb.font["head"].created = FIXED_TIMESTAMP
    fb.font["head"].modified = FIXED_TIMESTAMP
    fb.save(path)

    from fontTools.ttLib import TTFont

    written = TTFont(path)
    assert written.sfntVersion == "OTTO"
    assert ("CFF2" if cff2 else "CFF ") in written
    assert written.getGlyphOrder() == GLYPHS
    assert written.getBestCmap() == CMAP


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    build(False, OUT / "minimal-cff.otf")
    build(True, OUT / "minimal-cff2.otf")


if __name__ == "__main__":
    main()
