# Theme development

Status: six built-in appearances — Dark, Light, Glass, Wasteland Terminal, Classic Macintosh and Subway —
plus bounded external theme packages through local desktop import and native registry review links
(unreleased). See [external theme packages](theme-packages.md) for authoring and installation.
The registry's downloadable-package entries offer install-review links and file downloads; publishing
those changes is separate from implementing them. The source-development guide below covers
host-owned presentation behavior, not permission for packages to supply CSS. A screenshot is not
an installable theme. The [theme parity plan](theme-parity.md) describes the remaining work to move
first-party and third-party appearances onto one expressive, isolated package contract.

## How an appearance is built today

An appearance is source code in the app, not data:

- `THEMES` in `src/lib/types.ts` is a closed enum. `applyTheme(theme, accent)` in `src/lib/theme.ts` writes
  `data-theme` on `<html>` and the `--accent` custom property; the app persists the chosen value.
- `src/styles.css` defines each appearance as a token block, `[data-theme="glass"], [data-appearance="glass"] { … }`:
  colors, borders, radii, shadows, backgrounds and material filters. The same block is reachable through
  `data-theme` (a scoped section or deck) and `data-appearance` (the resolved appearance of a section or tile).
- Presentation rules are per appearance: `[data-appearance="terminal"] .control-tile { … }` changes geometry,
  label placement, slider orientation and material. These are opt-in selectors, not inherited from the deck theme.
- Geometry profiles (`src/lib/themePresentation.ts`, also validated for packaged themes) may set optional `minWidth`, an integer from 1–4096 CSS pixels. Auto width (absent `columnSpan`) chooses the smallest span meeting it from the rendered grid cell width and column gap, within the rule's existing column bounds. Without measurements or `minWidth`, the rule's default applies. Explicit saved widths stay deliberate and are only clamped to the rule's bounds. Inspector **Width → Auto** removes the saved width; deck documents still reject `columnSpan: null` and need no schema change. Horizontal dial Auto minima are calibrated with loaded fonts in Brave and rounded up (system-font profiles allow for platform differences): Dark/Light and bundled Midnight Maze use **130px** (48px face + 12px gap + 43.828px `100%` readout + 24px padding + 2px border); packaged Terminal uses **130px** (43.391px readout); Macintosh stays **134px** (47.016px readout); Subway uses **151px** (52px face + 20px gap + 26px padding/border, plus a system-font readout measuring 49.672px on macOS and up to 53px on Linux CI). The percent readout is wider than plugin `100`/`-20`, including Spotify volume, Home Assistant brightness and mixer levels. These rules allow one column; saved numeric widths remain deliberate, with no migration. Glass keeps its deliberate **2×2 stacked module**: it needs roughly 125px height, not a horizontal width minimum. Subway's compact dial heading keeps the face and its 5px focus ring clearance inside the existing 96px editor row. Phone dials no longer inherit the slider's 50px header minimum, which squeezed the face in compact 100px phone rows; slider headers are unchanged. A grid narrower than a minimum cannot manufacture space: CSS still caps the span to available columns. `Controls/Responsive theme dials/MeasuredAutoMinima` checks that actual face/readout/gap/insets fit within these thresholds using resolved built-ins (including Terminal's generated package in an isolated surface) and the imported Midnight Maze package, and covers narrow/wide editor/phone grids, one-column grids, numeric plugins, focus, stable order, explicit two-column widths and resize without commands. `ResponsiveAutoDials` additionally covers theme switching, safety gating and cancellation of an unfinished gesture on resize; `Inspector layout/AutoWidth` covers selecting and clearing widths.
- The app owns the controls, DOM, input handling, hit areas, focus, accessible names and the disabled/unknown/reading-failed semantics. Theme authors do not reimplement sliders, dials or switches. An appearance may restyle and rearrange the stable presentation slots listed in `src/styles.css` while preserving their behavior and accessibility. New integration functionality belongs to plugins, not themes.

To add an appearance: add the token block and its presentation rules, add the id to `THEMES`, add the Storybook
toolbar item in `.storybook/preview.tsx`, and add it to the standard fixture and exporter below so its stories and screenshots
exist. Also update the Rust `Theme` enum in `crates/zdeck-schema/src/deck.rs`, global and per-section Appearance menus, theme-color mapping, and schema/persistence/remote tests. This is an app-source change, not a supported custom-theme installation workflow. Keep new effects within what the existing tests already check (contrast, focus, reduced motion, forced
colors).

## Glass material direction

Glass uses a graphite `#15171B` canvas with broad, low-contrast neutral illumination. Only the functional
control layer carries silver-gray material: a crisp upper specular rim, weaker opposing edge and short
contact shadow. Editor chrome and reading surfaces stay quiet; labels are monochromatic, on toggles
switch to dark ink on luminous silver, and the user's accent still owns focus/selection. System UI type
is scoped to Glass; nested Dark/Light/Terminal sections retain their own type and controls. Geometry,
input semantics and semantic warning/execution colors are unchanged.

The base control paint is opaque. Translucency and blur are opt-in through `@supports backdrop-filter`;
reduced transparency or increased contrast restores opaque paint and explicit boundaries. Forced colors
uses system colors, visible focus and an explicitly preserved two-color slider value fill. No shaders,
refraction engine, dependency, or new motion is involved. This is a CSS approximation, **not native
optical parity**; browser checks do not verify macOS, Windows or Linux webview rendering.

Design references: Apple's [Materials](https://developer.apple.com/design/human-interface-guidelines/materials),
[Liquid Glass color](https://developer.apple.com/design/human-interface-guidelines/color#Liquid-Glass-color),
and [WWDC25 material guidance](https://developer.apple.com/videos/play/wwdc2025/219/) distinguish the
functional control/navigation layer from quieter content and do not prescribe an inherent glass color.
Community implementations inspected for ideas only:
[liquid-glass-recipes](https://github.com/wave2234/liquid-glass-recipes),
[hyalite--liquid-glass](https://github.com/VII-Cae/hyalite--liquid-glass), and
[nikdelvin/liquid-glass](https://github.com/nikdelvin/liquid-glass) (MIT). No source was copied.

## Classic Macintosh direction

Classic Macintosh (`macintosh`) takes its visual cues from early monochrome Macintosh windows and
[system.css](https://github.com/sakofchit/system.css): white panels, black outlines and hard offset shadows,
a two-pixel desktop checker, and striped title bars. ChicagoFLF is bundled locally from that project;
its repository MIT notice is recorded in `src/assets/system-css-LICENSE.txt`. Asset-specific font rights
remain unresolved: the embedded font copyright names Richard A. Ware (1990–92), with “All Rights
Reserved.” The surrounding repository's MIT notice alone does not establish redistribution permission
for the font. Resolve its provenance or choose a clearly licensed replacement before distributing a
new Macintosh theme package; conversion does not resolve licensing. The component CSS is original and
scoped to the existing appearance boundaries; system.css is not installed or globally imported.

Sliders retain native range behavior under dithered tracks and striped rectangular grips. Dials use ticked
monochrome bezels, a value arc and a rotating needle. Switches use square thumbs; pressed toggle buttons
invert their own face. Focus and instruments use black ink without overwriting the saved accent, so switching
themes restores the user's color. Error and warning colors remain distinct. No new input handling or motion
is introduced. Forced colors uses system surfaces, boundaries and dial/focus colors.

## Subway direction

Subway (`subway`) borrows the flat, square geometry and light typography of the Windows 8/Metro design
language without bundling a font or copying a component library. Settings → Themes → Theme settings offers
a **Subway** group with **Appearance: Light / Dark / Match zDeck**, declared in `src/themes/subway.json`.
Light remains the default; Match zDeck follows App appearance, not the OS. These are ordinary public
package declarations, not a privileged first-party setting. Third-party packages can declare the same
choices, app-following behavior and on/off options. Values are saved immediately, independently of decks
and exports, and apply to inherited/explicit sections, preview and connected phones. A package is never
retinted by another theme's choices, even when its base is Subway; missing packages keep the safe base
fallback. Persistence or phone synchronization failures stay visible in Settings and the editor footer.
See [the declaration and preference contract](theme-packages.md#declared-settings).

Light uses a white canvas; Dark uses a black canvas with charcoal tiles and light text. Action tiles are
opaque accent fields with ink labels in both tones, other tiles are flat gray, and section headings are tracked uppercase
with an accent square. There are no gradients, shadows, blur, textures or animated entrances. Segoe UI is
requested with the system sans stack as fallback; no font assets are added. Action tiles keep the saved accent
unchanged because ink text already clears 4.5:1 on it; small control marks (range grip, dial value arc,
toggle-on track, tile edge and heading square) use a darkened derivation of that same saved color so they
clear 3:1 on the white section, gray tile and flat track. Dark uses the saved accent directly for those marks
on dark fields, with black switch knobs and dark action-tile ink. The saved color is preserved, not replaced. Focus
keeps its own host-owned mix. Ranges keep a flat gray track, not an accent fill or gradient, with square grips on both
engines and an ink edge around each grip; dials are flat rings with an ink needle and a visible value.
Toggles use a square track/knob and pressed buttons keep a flat accent edge instead of dimming neighbours. Disabled,
unknown and reading-failed controls keep the host's existing signal. Forced colors replaces accent fills with
Canvas/Highlight and removes the remaining ornament; reduced motion already removes the hover transition.

Design references: [Metro (design language)](https://en.wikipedia.org/wiki/Metro_(design_language)),
[Metro UI](https://metroui.org.ua/) and the archived [Metro UI CSS v2](http://web.archive.org/web/2014id_/http://metroui.org.ua/css/metro.css).
The modern Metro UI library has moved to rounded shapes, so its current components were not copied. All CSS
in zDeck is original.

### Phone publication and compatibility

The editor publishes bounded generic preferences and app appearance through `theme_set_settings`, after
reading `theme_get_settings`. Native state persists explicit options in `theme-settings.v1.json` and
restores them before phone service startup. Authenticated HTTP/read-refresh/WebSocket snapshots carry
`themeSettings`; changing settings broadcasts without changing the deck/revision. Every renderer resolves
the same package declarations. Browser `app.subwayAppearance.v1` and native `subway-tone.v1.json` migrate
only when their generic replacement is absent, retaining the originals on failed saves. No old wire shim
is provided: reload phone clients after updating.

With Vite running, `CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node scripts/theme-settings-check.mjs <Vite URL>`
checks settings placement, Match zDeck changes, restart, editor/preview propagation, migration, narrow
layout and visible storage failure/retry. `Settings/Theme declarations/ThirdPartyParity` covers generic
third-party choices, on/off, isolated prepared surfaces and phone preview. `SubwayDarkDesktop` verifies
all five accent/button contrasts and small-control contrast; `SubwayDarkPhone` checks the dark phone
palette and square geometry. These are browser checks, not native/physical-phone parity claims; Rust
store and remote socket tests separately cover generic persistence and HTTP/WebSocket publication.

## The standard fixture is the developer workspace

`src/components/ThemePreview.stories.tsx` (`Themes/Theme preview`) renders one fixed sample deck for every
appearance, as `Desktop` and `Phone` stories per built-in id:

- one control for each presentation: button, slider, dial, toggle switch, toggle button and a numeric reading;
- normal active/inactive states, plus a toggle whose state is unknown and a reading that failed;
- desktop shows the five normal controls and the three reading/state examples in two side-by-side sections;
  phone keeps all eight controls in its single scrolling section;
- the same controls, labels and captions in every appearance — only the appearance changes, so a preview shows
  the theme and not different content;
- local preview semantics: nothing is executed or sent, and the controls stay keyboard reachable;
- the fixture scopes the appearance with `data-theme`/`data-appearance`, so the story's `theme` arg wins over the
  Storybook toolbar theme on the preview surface.

Each story's interaction test asserts that all six presentations render, that desktop has two sections while phone
has one, that the appearance tokens resolve at the fixture boundary (the page outside keeps its own appearance),
that appearance-specific presentation applies (Glass material, Terminal geometry and mono face, Subway flat
square fields and dial/slider paint) and that no tile overflows the viewport or its section. Glass additionally
measures the icon, label, switch track/state, dial, reading and the 44px target inside each tile at desktop, 390px
and a resized 320px shell, so the curved capsule inset and label/body spacing are checked on the content, not only
on the tile box. Subway checks square action fields, absence of gradient/shadow/blur, the Segoe stack, uppercase
headings, the light value type, the flat dial ring/needle, both engines' square slider grip declarations, and tile
bounds at a resized 320px phone. A dedicated accent story repeats the real computed contrast for all five saved
accents: action-tile ink at rest and hover (4.5:1), and the darkened grip, dial arc, toggle knob/track and
tile edge against the exact field each one touches (3:1). The action tile itself keeps the raw saved accent.

```bash
npm run storybook                                    # browse Themes/Theme preview
CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
  npx vitest run --project=storybook ThemePreview     # the same checks, headless
```

`npm run storybook:test` runs every story, including these.

## Screenshots for a registry or a review

The exporter drives the standard stories in an already running local Storybook. It never fetches a remote site,
adds no dependency and writes outside the app; commit nothing it produces.

```bash
# In one terminal: npm run storybook (stop it when finished).
# In another terminal:
npm run theme:previews -- --url http://127.0.0.1:6006 --out /tmp/zdeck-theme-previews --themes glass,terminal
```

- `--url` is required and must be a local Storybook (`localhost`, `127.0.0.1` or `::1`); other hosts are refused.
  `--out` is required; `--themes` takes built-in ids and defaults to all six.
- Playwright launches your installed Chromium-based browser through `CHROME_BIN`. On macOS the Brave path
  (`/Applications/Brave Browser.app/Contents/MacOS/Brave Browser`) is the default; elsewhere `CHROME_BIN` is required.
- Fixed viewports: desktop 1200×800, phone 390×844, device scale factor 1. The run asks for reduced motion, `en-US`
  and UTC so the reading caption is stable, waits for fonts and two rendered frames, and disables CSS animations
  while capturing.
- The desktop capture measures `[data-testid="theme-preview-content"]`, then uniformly scales and centers it to
  fit a 28px margin inside 1200×800. It does not crop: the tightest of width and height decides the scale, so the
  narrow tall Glass group and the widescreen Dark group both stay whole. Phone keeps its natural layout.
- Before writing a file it checks that the requested appearance is the one rendered, that all six presentations are
  present and that neither a tile nor the scaled content group overflows the viewport. A failed check aborts
  instead of shipping a wrong picture.
- Output: `zdeck-theme-<theme>-<viewport>.png` for each requested id, plus `manifest.json` listing the story id,
  viewport, pixel dimensions, the desktop `contentScale`, byte size and SHA-256 of every file, so a consumer can
  pair exact bytes with a release.

Quote the dimensions and hashes with the files. They describe these PNGs, not the app on a phone or in the
Tauri webview.

## Validation limits

- These stories and screenshots cover the browser at two sizes. They are not accessibility, performance or native
  parity evidence; check keyboard and screen-reader behaviour, forced colors, reduced motion, long labels, large
  decks and the desktop/phone shells separately.
- The six built-in ids remain the closed base-theme enum. External packages use separate exact-version references and the bounded [package format](theme-packages.md), imported locally in the desktop app. The registry’s source-preview records still do not provide package downloads; only separately validated downloadable-package entries do. Do not present an exported PNG as an installable theme or infer package support from it.
- A future appearance format still needs a validated, bounded data parser and the platform evidence described in
  [theme store](theme-store.md); a picture of a theme is not that evidence.
