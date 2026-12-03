# External theme packages

Status: local desktop import, preview, explicit install, apply/remove, persistent catalog, deck v4
references, authenticated phone delivery and desktop registry install links are implemented
(unreleased). Registry-signed theme releases and one-click installation from the website are not
implemented. Manual native verification on all three operating
systems remains a release gate. This document describes the bounded data contract implemented
in `src/lib/themePackage.ts` and `crates/zdeck-schema/src/theme_package.rs`, the host-owned catalog
primitive in `src-tauri/src/theme_store.rs`, and the renderer flow in
`src/lib/customThemes.ts`, `src/components/ThemesSettingsCard.tsx`, `src/lib/theme.ts` and
`src/lib/remotePhone.ts`.

## Contract

A package is one UTF-8 JSON object with schema `1`, at most **16 KiB of exact input bytes**
(including whitespace), and these top-level fields only:

| Field | Required value |
| --- | --- |
| `schema` | integer `1` |
| `kind` | `"zdeck-theme"` |
| `id` | `^[a-z][a-z0-9-]{0,63}$` |
| `version` | three integer components of 1–4 digits, such as `0.1.0` |
| `name` | nonempty trimmed metadata text, at most 80 UTF-8 bytes |
| `author` | nonempty trimmed metadata text, at most 160 UTF-8 bytes |
| `license` | nonempty trimmed metadata text, at most 80 UTF-8 bytes |
| `source` | nonempty trimmed metadata text, at most 512 UTF-8 bytes |
| `appearance` | appearance object below |
| `settings` | optional array of at most 8 declarations below |

Metadata text must not contain control characters, and leading or trailing whitespace is rejected.
`source` is plain metadata. Never fetch or execute it, and never turn it into a rendered link
without a separate, explicit UI decision.

`appearance` accepts only these fields:

| Field | Required value |
| --- | --- |
| `base` | one existing built-in appearance: `dark`, `light`, `glass`, `terminal`, `macintosh`, `subway` |
| `motif` | `none` or `maze` |
| `colors` | exactly the 15 keys below, each matching `^#[0-9a-f]{6}$` |
| `tileRadius` | integer `0`–`32` |
| `sectionRadius` | integer `0`–`32` |

Required color keys: `bg`, `bgSoft`, `surface`, `surface2`, `surface3`, `border`,
`borderStrong`, `text`, `textMuted`, `textFaint`, `danger`, `warning`, `maze`, `pellet`,
`tileSurface`.

Unknown fields are rejected at every object. Missing fields, `null`, arrays, wrong types, unsafe
integers, non-integer radii, unknown bases or motifs, malformed hex colors and over-limit metadata
are rejected rather than silently dropped. There is no arbitrary CSS, selector, `url()`, remote
asset, HTML, JavaScript or font field. A package also must not contain its own digest.

## Declared settings

Settings are data, not code. Built-in Subway declares its options in `src/themes/subway.json` using
this same public contract. Installed JSON packages and schema-2/schema-3 archive fallback packages
can declare the same controls and receive the same resolution, persistence and phone rendering.
Packages without settings keep their existing behavior. Static presentation profiles are unchanged.

Each declaration has exactly `id`, `label`, `default`, and `options`. IDs use the package ID grammar;
labels are trimmed, nonempty, control-free text of at most 80 UTF-8 bytes. Setting IDs are unique
within a package. There must be 2–8 options, each with exactly `id`, `label`, and `appearance`;
option IDs are unique within their setting, and `default` must name an option. Two labeled options
express an on/off setting without a second value type.

```json
{
  "id": "contrast",
  "label": "Contrast",
  "default": "off",
  "options": [
    { "id": "off", "label": "Off", "appearance": {} },
    { "id": "on", "label": "On", "appearance": {
      "colors": { "bg": "#000000", "text": "#ffffff" },
      "tileRadius": 0, "sectionRadius": 0, "colorScheme": "dark"
    } }
  ]
}
```

An option's `appearance` is either a sparse override object or an object with **exactly** `light`
and `dark` sparse override objects. The latter follows zDeck's current app appearance, and is
available to every package. For example, an option named `match` can declare:

```json
{ "id": "match", "label": "Match zDeck", "appearance": {
  "light": { "colors": { "bg": "#ffffff", "text": "#000000" }, "colorScheme": "light" },
  "dark": { "colors": { "bg": "#000000", "text": "#ffffff" }, "colorScheme": "dark" }
} }
```

Sparse overrides accept only `colors` (any subset of the existing 15 keys, using the same lowercase
hex grammar), `tileRadius`, `sectionRadius` (integers 0–32), and `colorScheme` (`light` or `dark`).
Empty overrides are valid; explicit nulls are not. No base, motif, CSS, URL, selector, asset or script
can be selected. Scheme also selects the host's readable small-accent weight: 50% for light and
100% for dark. Package authors remain responsible for palette contrast. The existing package/archive
byte budgets still apply. Duplicate JSON keys are rejected at every nested object.

Resolution starts with the package appearance, then merges the selected option for each setting in
declaration order; later declarations win on overlapping tokens. Unknown stored setting/option IDs
are not executed: undeclared settings are ignored and an unknown option uses the declared default.
The editor, phone preview, remote phone and isolated archive surfaces all use this resolver.
**Settings → Themes → Theme settings** groups declarations by each exact theme used by the active
deck and its sections, including sections on other pages; unused installed packages add no controls.

### Preference storage and phone publication

Explicit options are separate from decks, exports and package files. Browser editor storage uses
`app.themeSettings.v1`; the native portable store uses `<app-data>/theme-settings.v1.json` with
atomic same-directory writes and live watch notifications. Values are saved on apply, not on quit.
The browser/wire preference shape is `{ "values": { "<identity>": { "<setting-id>": "<option-id>" } }, "appAppearance": "dark" }`.
The native file wraps it as `{ "value": <preferences>, "applied": true }`; `applied` distinguishes a
completed editor apply from an initial native-only legacy migration, including across a crash before
browser migration. This is migration bookkeeping, not persisted execution state.
Identity is `builtin:<theme-id>` or the exact installed `id@version#digest`; different package digests
never inherit choices. At storage, IPC and wire boundaries the limit is 64 identities, 8 values per
identity, valid IDs and 80 KiB serialized preferences. Settings never contain execution/safety state.
Save/read errors stay visible without blocking launch; failed saves can still affect this session.
The editor waits for native restoration before publishing, so startup defaults cannot erase a native
choice. Invalid persisted data is reported rather than silently treated as successful persistence.

On first load, an absent generic browser record migrates `app.subwayAppearance.v1` including
`match`; an absent native generic file migrates the resolved choice in `subway-tone.v1.json`.
Browser explicit choices take precedence during initial native migration; thereafter a valid saved
native generic record is authoritative on startup, so a stale browser copy after a storage failure
cannot erase a successful native save. Values merge per setting, not by replacing whole theme groups.
An explicit retry keeps current session choices. Old inputs are retained, including after failed
migration writes, and a failed migration is reported for retry.
No migration runs once the corresponding generic record exists.

Local-editor-only IPC is `theme_get_settings` / `theme_set_settings`. Authenticated HTTP state,
read-refresh and WebSocket snapshots carry `themeSettings` (bounded preferences plus app appearance),
so a setting/app-appearance change updates phones without a deck edit or revision change. Settings
are included before snapshot size accounting; their 80 KiB budget is additional to the 144 KiB theme
source/hint budget and remains within the 512 KiB snapshot limit. Malformed preferences fail closed
in phone parsing. Reload phone clients after updating: the old Subway-only wire field is removed,
with no compatibility shim. Prepared descriptors use validator generation `theme-assets-2`, avoiding
trust in older cached validation results; the native catalog can reprepare retained raw archives.

## Parsing

- TypeScript: `parseThemePackageBytes(bytes: Uint8Array)` returns a validated `ThemePackage` or
  `null`, rejecting BOM, invalid UTF-8, malformed JSON and duplicate keys.
  `validateThemePackage(value: unknown)` validates a parsed value’s fields and values.
- Rust: `parse_theme_package(bytes: &[u8]) -> Option<ThemePackage>` does the same through
  `serde` with `deny_unknown_fields` plus explicit validation.

Both implementations share the same valid sample bytes in
`tests/fixtures/theme-packages/midnight-maze.json`. The sample package
`packages/themes/midnight-maze.zdeck-theme.json` maps the Midnight Maze prototype palette to safe
tokens (for example maze `#3158ff`, pellet `#ffe34b`, tile surface `#101a38`). Authorship and
licence come from this repository (`Zane Helton`, MIT).

## Try Midnight Maze

1. Open the desktop app, then **Settings → Themes → Installed themes**.
2. Choose **Import theme file…**, then `packages/themes/midnight-maze.zdeck-theme.json` from this repository.
3. Inspect the local preview and choose **Install theme**. Your current appearance stays unchanged.
4. Choose **Use for deck**, or select the installed version in a section’s Appearance menu.
5. To remove it, explicitly replace its deck and section references with built-in appearances first.
   The native host also refuses removal while Trash still references the package.

The example supplies colors, radii and a sparse host-rendered maze motif. Pixel icons remain a
separate prototype asset set, not part of this package or an installed icon pack.

## Registry theme install links

The desktop handles one native-only link shape:

```text
zdeck://themes/install?id=<id>&version=<exact version>&sha256=<64 lowercase hex>
```

Only Tauri deep-link delivery reaches this handler; the renderer cannot submit a URL. The link is
parsed strictly: at most 512 ASCII bytes, exactly `id`, `version` and `sha256`, no fragment, and no
unknown, duplicate or encoded field names. Values may be percent-encoded. The ID, version and
digest use the same rules as a package reference.

The native host fetches the package from the build-owned configured registry website at:

```text
/theme-packages/<id>/<version>/<sha256>.zdeck-theme.json
```

No URL, filesystem path or registry host crosses IPC. The fetch reuses the existing release HTTPS
transport: no redirects, JSON content type, a bounded response of at most 16 KiB and a 30-second
deadline. Loopback HTTP preview websites are not fetched by that transport; use a local file there.
The exact response bytes must match the link SHA-256, and the package ID and version must match
before the package parser accepts them. Only then is the exact source handed to the local editor.

An arriving link resolves to the same **Preview → Install theme** card as a local import. It never
installs or applies a theme by itself, and the active appearance is unchanged until an explicit
**Use for deck**. The renderer listens for `theme-link-changed` and also reads the initial native
view, so a cold-start link is picked up once. One review is active and one identity may wait;
deduplication is capped at 128 retained identities without evicting an active or waiting identity.
Terminal dismissal releases that identity, allowing the same link to open a fresh review.
Duplicate links raise the window without a
second prompt. **Cancel**, **Dismiss** and **Retry** clear or retry only the exact opaque review
token. A linked preview does not replace an import preview already in progress; it waits until that
preview is cancelled. Theme links and plugin archive links have separate review inboxes.

## Custom theme references

A deck or installation record that later refers to a custom appearance needs an exact reference,
validated separately from package bytes:

```json
{ "id": "midnight-maze", "version": "0.1.0", "digest": "<64 lowercase hex sha256>" }
```

`CustomThemeReference` accepts exactly `id`, `version` and `digest`; `id` and `version` follow the
package rules and `digest` is 64 lowercase hexadecimal characters. Deck schema v4 stores these
references on the deck and optionally its sections; v1–v3 documents migrate in memory without an
automatic rewrite. Older apps cannot read v4 decks: update desktop and phone assets together.
A package never supplies its own reference digest.

## Native catalog storage

The host owns `<app-data>/themes.v2.json`, the one authoritative catalog (schema 2). The renderer
never supplies this path. Each entry keeps only derived metadata — package, exact reference,
format (`json` or `archive`), `rawBytes` and an optional prepared generation — while the **exact
source bytes** live as digest-addressed objects under `<app-data>/theme-assets/raw/`: `.json` for
schema-1 package text and `.zip` for Terminal archives. A row's package and reference are
revalidated against its raw object on every read. Terminal archives keep their canonical
`zdeck-archive:` wire source. Prepared schema-3 asset archives stay internal and are not surfaced
by this wire shape yet.

The schema-1 `<app-data>/themes.v1.json` is a **read-only migration input**. On the first read or
mutation it is validated in full; JSON rows keep their exact UTF-8 bytes and `zdeck-archive:`
rows are decoded to exact ZIP bytes, both published and read back before the v2 index is committed
last. The v1 file is preserved byte-exact and never written again. Once v2 exists it alone is
authoritative: a corrupt v2 fails visibly and never falls back to v1. An older binary sees only
the preserved v1 and misses later installs.

Limits:

- one JSON package: 16 KiB exact bytes; one schema-2 archive source: 64 KiB;
- at most 16 installed packages in total across both formats, sharing one id+version namespace;
- raw objects: 64 MiB, prepared assets 128 MiB and descriptors 16 MiB in aggregate;
- the serialized index: at most 256 KiB, checked before any disk work (raw bytes are separate).
- installing an exact duplicate (same id, version and digest) is idempotent and does not rewrite
  the index; the same id and version with a different digest is a visible conflict across both
  formats; different versions of one id may coexist.

Reads are bounded before reading and accept only regular files; a symlink or directory at a
catalog or object path is rejected. A missing catalog is empty and writes nothing until the first
install; a non-empty v1 migrates on first use. A corrupt, oversized or invalid index (unknown
fields, wrong schema, invalid package, duplicate id+version) fails visibly and its bytes are
preserved; it is never treated as empty, derived from v1, or overwritten. Every mutation
publishes and verifies its raw object first, then commits the index through a `create_new`
temporary file that is flushed, synced and renamed over the destination. A failed commit leaves
the previous index healthy. Filesystem work runs off the GUI thread; construction performs no
I/O, so a catalog or settings problem cannot prevent launch.

`ThemeStore` exposes asynchronous `list()`, `install(bytes)` and
`remove(reference, in_use_references)`. Errors are typed and serializable. Removal refuses any
reference supplied by the trusted caller, including Trash; it never edits a deck. Removal commits
the index first and leaves raw objects unreachable for a future collection pass. Native commands
obtain this list from the authoritative saved deck, not renderer claims. Each command
requires the local main editor window; the renderer never supplies a filesystem path.

## Renderer import, preview, install, apply and remove

Settings → Themes (`#/settings/themes`) groups the deck theme chooser with installed-theme management.
General keeps app appearance and accent; Themes groups active themes' declared controls in its Theme settings card. Theme install links and missing-package
recovery links open Themes directly.

`ThemesSettingsCard` lists installed packages with id, version, author, licence, source text and
the exact SHA-256 digest. Importing picks one local source file, validates its bounded bytes and
renders a local preview using the real shared `ControlTile`; only the explicit **Install theme**
action calls the native installer. Installation never applies a theme and never arms controls.

Applying is explicit and uses the existing deck history and save path:

- **Use for deck** stores an exact `CustomThemeReference` through `setCustomTheme`.
- The deck Appearance dropdown lists built-ins plus installed packages under their exact
  `id@version#digest` identity. The section menu does the same through `setSectionCustomTheme`.
- Removing an installed theme is disabled with an explanation while the current deck uses it.
  Choosing a built-in appearance explicitly replaces that selection’s package reference, not the
  installed package or references in other sections.
- A missing or different-digest reference keeps its deck/section reference and shows a visible
  recovery choice: import the exact package or explicitly choose a built-in appearance. It never
  substitutes another version or digest, and it never clears a reference silently.
- Catalog load failures stay visible in Settings but do not block launch. Built-ins keep working.

Resolution is shared by the editor, local phone preview and remote phone. A package may map only
the 15 documented hex colors and two integer radii to host tokens; it cannot supply CSS, selectors,
URLs or assets. The package `base` still owns geometry, focus and interaction behavior. The sparse
maze/pellet motif is host-owned SVG generated from validated `maze` and `pellet` colors, drawn at
320px with `.12`/`.25` opacity only on a resolved custom deck/section/phone surface.

Package tokens are never written to `document.documentElement`. `applyTheme` applies only the
saved light or dark app appearance and accent, and clears any legacy package inline tokens and
`data-custom-*` attributes from the root on every call. The editor keeps the package background
and motif only behind `.deck-sections`, not behind transparent topbars, inspector text or recovery
instructions. Settings, setup and install-review chrome keep the app appearance root values. Local and remote phone surfaces scope the full palette to `.phone-shell`
and `.remote-app`, and the install preview scopes it to `.theme-preview`. Switching to a built-in
appearance removes every scoped inline custom property.

## Phone delivery client

The authenticated `GET /api/v1/state`, reading refreshes and websocket snapshots may include
`externalThemes: Array<{ reference, source }>` and an optional `themeError`. The client:

- accepts at most 16 entries and at most 128 KiB of serialized `externalThemes`;
- re-validates every package source (untrusted even when the authenticated desktop supplied it),
  requires the source id/version to match the exact reference and rejects duplicate identities;
- fails closed on a malformed payload rather than rendering a silently different theme;
- keeps the deck's reference and shows a visible warning when a definition is absent, including
  after reconnect.

## Limitations and next stages

- No registry download, signing, deck export/import or one-click install is added here.
- Oversized appearance delivery drops optional definitions with a visible warning rather than
  disconnecting an otherwise valid phone snapshot. Saved references remain unchanged.
- Native removal checks the saved deck before catalog removal; a concurrent deck edit can introduce
  a missing reference afterward. Recovery preserves that reference and asks for the exact package.
- Built-in appearances remain the only values in the `Theme` enum. Custom identity stays in
  `CustomThemeReference`; control tiles receive only the validated built-in base for geometry.
- Authenticated release/catalog identity is future work. A SHA-256 digest proves byte identity,
  not authorship. Do not treat a parsed or installed package as trusted provenance.
- Contrast, forced colors and reduced motion use the fixed base palette and host tokens; a package
  cannot add motion or unrestricted styling. Native three-platform parity is not claimed by these
  browser/unit checks.

## Registry previews

`Themes / External theme preview` renders the validated Midnight Maze package on the same
`zdeck-sample-deck-1` controls as the built-in themes. Inherited sections keep the app’s opaque
panel treatment; only the outer background carries the package motif. Pixel icons are not injected.

With `npm run storybook` running, capture the registry’s genuine fixed-size PNGs:

```bash
CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
  node scripts/external-theme-preview.mjs --url http://127.0.0.1:6006 --out /tmp
```

The desktop capture fits the shared fixture at 1200×800 using the built-in exporter’s framing;
the phone renders naturally at 390×844. No image post-resize is applied. Recapture when the exact
package or host rendering changes; screenshots are browser evidence, not native verification.

Checks used for this foundation:

```bash
npm test -- tests/themePackage.test.ts
npm run typecheck
cargo test --locked --manifest-path src-tauri/Cargo.toml -p zdeck-schema
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib theme_store
```
