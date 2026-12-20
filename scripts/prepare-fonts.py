"""Split each Halden face into a Latin file and a file with every other glyph.

The browser downloads a face only when the page uses a character in its
unicode-range, so the page (Latin text; Chinese falls back to PingFang) loads
only the Latin files. No glyph is dropped: together the two files cover the
original character map, and each keeps every layout feature, hinting and
metric of the source font.

Usage: python3 scripts/prepare-fonts.py   (needs fonttools and brotli)
Sources: assets/fonts/halden/<face>.woff2, the full faces, kept in place.
Output:  assets/fonts/halden/<face>-latin.woff2 and <face>-ext.woff2, and the
         unicode-range lists printed for the @font-face rules in index.html.

Adapted from DriveScene-Studio scripts/prepare-fonts.py, with the Greek mu
added to the Latin file because the PM2.5 titles (18 μg/m³) use it.
"""
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

FONTS = Path(__file__).resolve().parent.parent / 'assets/fonts/halden'

# Basic Latin, Latin-1, the spacing modifiers and punctuation that Latin text
# uses, the Greek mu of μg/m³, the euro and trade marks, and the minus sign.
LATIN = [(0x0000, 0x00FF), (0x0131, 0x0131), (0x0152, 0x0153), (0x02BB, 0x02BC), (0x02C6, 0x02C6),
         (0x02DA, 0x02DA), (0x02DC, 0x02DC), (0x0304, 0x0304), (0x0308, 0x0308), (0x0329, 0x0329),
         (0x03BC, 0x03BC), (0x2000, 0x206F), (0x20AC, 0x20AC), (0x2122, 0x2122), (0x2191, 0x2191),
         (0x2193, 0x2193), (0x2212, 0x2212), (0x2215, 0x2215), (0xFEFF, 0xFEFF), (0xFFFD, 0xFFFD)]

# The ext range may span characters Halden lacks, which then fall back as
# before, but never Chinese, Japanese, Korean, full-width forms or emoji, so
# Chinese text does not download the ext file.
KEEP_OUT = [(0x2E80, 0xA4CF), (0xAC00, 0xD7FF), (0xF900, 0xFAFF), (0xFE10, 0xFE1F), (0xFE30, 0xFE4F),
            (0xFF00, 0xFFEF), (0x1F170, 0x1F84F), (0x20000, 0x3FFFF)]


def within(cp, ranges):
    return any(a <= cp <= b for a, b in ranges)


def spans(codepoints):
    out = []
    for cp in sorted(codepoints):
        if out and cp == out[-1][1] + 1:
            out[-1][1] = cp
        else:
            out.append([cp, cp])
    return out


def merge(ranges, blocked):
    out = [list(ranges[0])]
    for a, b in ranges[1:]:
        gap = (out[-1][1] + 1, a - 1)
        if not any(x <= gap[1] and gap[0] <= y for x, y in blocked):
            out[-1][1] = b
        else:
            out.append([a, b])
    return out


def css(ranges):
    return ', '.join('U+%04X' % a if a == b else 'U+%04X-%04X' % (a, b) for a, b in ranges)


def options():
    o = subset.Options()
    o.layout_features = ['*']
    o.layout_scripts = ['*']
    o.name_IDs = ['*']
    o.name_languages = ['*']
    o.name_legacy = True
    o.hinting = True
    o.legacy_kern = True
    o.notdef_glyph = True
    o.notdef_outline = True
    o.glyph_names = True
    o.prune_unicode_ranges = False
    o.prune_codepage_ranges = False
    o.recalc_bounds = False
    o.recalc_timestamp = False
    o.recalc_average_width = False
    o.recalc_max_context = False
    o.drop_tables = []
    o.passthrough_tables = True
    o.canonical_order = False
    o.flavor = 'woff2'
    return o


def main():
    printed = None
    sources = [f for f in sorted(FONTS.glob('*.woff2')) if not f.stem.endswith(('-latin', '-ext'))]
    for source in sources:
        cmap = set(TTFont(source).getBestCmap())
        latin = [cp for cp in cmap if within(cp, LATIN)]
        ext = [cp for cp in cmap if not within(cp, LATIN)]
        for part, codepoints in (('latin', latin), ('ext', ext)):
            # Keep the source's font-wide bounds: recomputed from fewer glyphs
            # they shrink, and Chrome on macOS then rasterises some edges
            # 1-4/255 differently even though every outline is unchanged.
            font = TTFont(source, recalcTimestamp=False, recalcBBoxes=False)
            subsetter = subset.Subsetter(options())
            subsetter.populate(unicodes=codepoints)
            subsetter.subset(font)
            font.flavor = 'woff2'
            font.save(FONTS / f'{source.stem}-{part}.woff2')
        ranges = (css(spans(latin)), css(merge(spans(ext), spans(latin) + KEEP_OUT)))
        if printed and printed != ranges:
            raise SystemExit(f'{source.name} covers different characters from the other faces')
        printed = ranges
    print('latin:', printed[0])
    print('ext:  ', printed[1])


if __name__ == '__main__':
    main()
