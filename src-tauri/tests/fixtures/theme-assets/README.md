# theme asset object fixtures

`minimal.zip` is a hand-built, uncompressed (STORED) schema-3 theme archive used by the
`theme_asset_store` unit tests. It contains exactly `manifest.json`, `surface.css`, `LICENSE.txt`
and one declared asset, `assets/paper.png`.

- Fallback package metadata is copied from `tests/fixtures/theme-packages/midnight-maze.json` (MIT).
- `assets/paper.png` is a byte-for-byte copy of
  `crates/zdeck-plugin-host/src/theme_image_fixtures/tiny.png` (MIT, part of this repository).
- The archive was generated once with the Python standard library `zipfile` module (fixed 1980
  timestamps, no extras, no compression). It is a test fixture only: it is not a shipped built-in
  theme, an authored design or a licensing statement.

`pipeline.zip` uses the same package, license and tiny PNG, and adds `assets/body.otf`, a
byte-for-byte copy of `crates/zdeck-plugin-host/src/theme_font_fixtures/minimal-cff.otf`
(original synthetic MIT fixture documented in that directory). Its stylesheet references both
the image and the font. It drives the real worker -> store -> restart -> resource-read pipeline;
it is not a shipped theme or a third-party asset.

`duplicate-assets.zip` uses the same package and license, a plain `.deck { color: red; }`
stylesheet, and three declarations (`assets/paper0.png` through `paper2.png`) containing the
same original tiny PNG bytes. It was generated with Python `zipfile`, STORED members, fixed
2020-01-01 timestamps and no extras. It tests shared digest objects without discounting
per-declaration aggregate pixel budgets; it is not an additional design or third-party asset.
