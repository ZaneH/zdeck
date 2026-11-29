# Theme font fixtures

Minimal OpenType/CFF (CFF 1) and OpenType/CFF2 fonts for the theme font
boundary in `../theme_font.rs`.

## Provenance

These fonts are original synthetic test data, not copied or converted from any
third-party font:

- The outlines are simple geometric paths authored for zDeck in
  `scripts/generate-theme-font-fixtures.py`: a hollow notdef box, an empty
  space, a filled triangle mapped to `A`, and a hollow triangle mapped to
  U+25B3. No Geist, Chicago or other font outlines are used.
- The code and generated outlines are covered by the repository's root
  [MIT license](../../../../LICENSE), copyright Zane Helton.
- The family name is the unique synthetic name `zDeck Test Outline`, PostScript
  name `zDeckTestOutline-Regular`. No existing family or trademark is borrowed.

## Files

| File | Flavor | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `minimal-cff.otf` | `OTTO`, `CFF ` | 1604 | `997841eaab67023233c9b6890664eddbb9537d696be238b235d0598f487ece9c` |
| `minimal-cff2.otf` | `OTTO`, `CFF2` | 1504 | `e106d8b7249198f500c8e6ced13481fd7b6564fd726eba34b348846e9a896645` |

Both contain only `CFF `/`CFF2`, `OS/2`, `cmap`, `head`, `hhea`, `hmtx`,
`maxp`, `name` and `post`. Glyph order is `.notdef`, `space`, `A`, `triangle`;
`cmap` maps U+0020, U+0041 and U+25B3. `head` has fixed timestamps
(`3851884800`, 2026-01-01T00:00:00Z) so repeated generation is byte-identical.

## Regenerating

FontTools is a fixture-generation tool only, never a project or runtime
dependency and never installed globally. Install the exact version into a
throwaway directory and run the generator through `PYTHONPATH`:

```bash
python3 -m pip install --target /tmp/zdeck-font-fixture-tools fonttools==4.69.1
PYTHONPATH=/tmp/zdeck-font-fixture-tools python3 scripts/generate-theme-font-fixtures.py
```

The generator uses the installed `FontBuilder`, `T2CharStringPen` and
`setupCFF`/`setupCFF2` APIs. Re-running it reproduces the hashes above.

## Verification

- FontTools 4.69.1 loads both files and reports the tables, glyph order, cmap,
  metrics, fixed head timestamps and `maxp` version 0.5 (0x00005000).
- The vendored OTS 9.3 (`vendor/fontsan`) sanitizes both fonts and keeps `CFF `
  and `CFF2` respectively; `prepare_theme_font(.., ThemeFontKind::OpenType)`
  returns rewritten `OTTO` output.
- This proves the sanitizer boundary only, not native WebView rendering.

## Minimal CFF2 constraints

`minimal-cff2.otf` is valid but deliberately minimal: no `fvar`/`avar`/`STAT`,
no variation store (`vstore`), one font dict (FDArray/FDSelect not CID-keyed)
and no hinting. It has no variable axes, so it cannot test axis interpolation;
add a variable CFF2 fixture if blend/`vsindex` behavior needs coverage. CFF2
charstrings carry no advance widths; widths live in `hmtx`.
