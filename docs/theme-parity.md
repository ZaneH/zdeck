# First- and third-party theme parity

Status: implementation plan, **not a supported package format**. Current schema-1 JSON packages
remain palette/radius overlays with a built-in base and host-owned motif. Install links do not
expand that format's capabilities. See [theme packages](theme-packages.md) for what works today.

## Product contract

Built-in appearances must eventually be shipped through the same package validator, presentation
contract and renderer as third-party appearances. No first-party-only styling path, private motif
API or privileged layout preset should be required to reproduce a built-in. The five existing
built-in identifiers remain migration/fallback aliases, not permission to bypass the public format.

Parity means type, local fonts and raster assets, gradients/textures, borders/shadows/materials,
control-specific slots and states, responsive layouts, and accessibility media queries. It does
not mean scripts, new actions, replacement control handlers, remote resources, or permission to
style installation confirmations. Trusted chrome is outside the package boundary for **both**
first-party and third-party themes; built-ins must not retain a privileged chrome stylesheet.
An application-chrome appearance preference is host-owned and separate from a deck's package.
Independent icon packs remain separate from themes.

The host owns accessible names, keyboard behavior, action delivery, execution gating, visible
failure/unknown states, focus and minimum hit areas. A theme can radically change presentation,
but cannot provide executable markup or change an action's meaning. These constraints apply to
built-ins too. Screenshots cannot prove accessibility or native support.

## Existing implementation constraints

- `src/styles.css` contains both trusted application chrome and appearance-specific tokens/rules.
  Glass uses container queries and vertical ranges; Terminal uses segmented tracks and scanlines;
  Macintosh uses a bundled font and stipple. Those capabilities are absent from schema 1.
- `src/lib/theme.ts` now keeps schema-1 package tokens off the document root. Package palettes stay
  on explicitly scoped surfaces: sections, phones, previews and the editor shell described below.
  The motif backdrop remains limited to `.deck-sections`. Unit and browser regressions cover this
  foundation; it is **not** the stylesheet isolation boundary required for expressive packages.
- The editor shell now takes a scoped ambient palette on the editor route only: validated host
  tokens from `editorThemeStyle` go on `.app-shell`, and the built-in Terminal resolves the same
  palette as its imported archive. Settings, install, recovery and safety UI are excluded; dialogs,
  alerts, status, footer, recovery and update containers redeclare the trusted base tokens instead
  of inheriting the package palette. The document root keeps `applyTheme`'s built-in base, so this
  is still not full CSS parity for host chrome, native window chrome or native fonts. Palette
  validation is not a contrast certification: ambient editor colors follow the chosen package,
  while trusted recovery controls remain readable even with a black-on-black palette.
  `node scripts/theme-ambient-check.mjs http://127.0.0.1:4173/` checks the actual built App in Brave
  against a local preview server, including reload, route cleanup and root/footer isolation.
  Storybook's `Themes/Editor atmosphere` covers built-in/imported equivalence and hostile colors.
- `src/lib/themePresentation.ts` now validates ordered presentation profiles: slider axis, action/
  presentation matches, bounded default/min/max spans and shape hooks. All five built-in profiles
  use that validator and the same resolver; `ControlTile` accepts only the validated profile type.
  Geometry and input semantics no longer branch on a theme name. Glass vertical paint now keys
  on the resolved `data-slider-axis`, so a supplied horizontal profile does not retain vertical
  input styling. Appearance-specific CSS still needs migration into packages.
- Editor, local phone and authenticated remote phone resolve themes separately through the shared
  `ResolvedTheme` contract. Mixed sections must remain independent in all three.
- Schema-1 packages are capped at 16 KiB, the native catalog at 256 KiB, and phone theme delivery at
  128 KiB. Fonts/images require a separate bounded asset pipeline, not base64 stuffed into snapshots.

## Boundary decision — still experimental

`IsolatedThemeSurface` is now a reusable, theme-name-independent frame component. It accepts
prepared stylesheet text and trusted React children, keeps fixed HTML and a script-blocking CSP,
retains identical stylesheet nodes across callback rerenders, and measures intrinsic content in
both directions. Oversized content scrolls at a 16,384 px host-height ceiling. Repeated two-size
viewport feedback freezes autosizing until content/font/width changes; this is not a complete
rendering-DoS solution (other cycles, costly filters and animation still need evaluation).
Stories exercise cleanup/remount, growth/shrink, the height cap, feedback recovery and a supplied
vertical profile on a Dark appearance; the boundary script verifies real pointer/keyboard commits.
The component is not yet wired into editor/phone sections, and no package CSS reaches it at runtime.
Its blob-only image policy also requires a host-owned resolver for existing custom-icon data URLs;
do not weaken the package resource boundary to make those icons work. Archive font/image parsing,
resource storage/delivery, section/editor event integration and native verification remain open.

The initial proposal below is not a settled renderer choice. A sandboxed iframe without
`allow-scripts` is also being tested with the actual React controls: it could contain global CSS
and painting without a home-grown selector security policy, but must first preserve focus, menus,
pointer capture, sizing and drag/drop. Neither approach is enabled for imported styles today.

The shadow-tree alternative uses a tree per themed surface, host-owned containment and an
immutable shared control stylesheet. Keep settings, dialogs, editor actions and other trusted UI outside that tree. Package
styles may address documented presentation slots inside it, never the shadow host or document.
Root/shell background and section surfaces need explicit separate boundaries so deck styling does
not inherit into a section with another theme.

**Shadow DOM alone is not a security sandbox.** An authoritative standards-based CSS parser must
accept or reject a package under a documented policy before rendering. Do not prefix selectors
with regexes or call arbitrary downloaded CSS safe because it uses a shadow tree.

The policy must address escaped selectors and CSS values, custom properties, nesting, complexity
and rule-count bounds, every URL-bearing syntax, imports, font registration, animation names,
global at-rules, host/slot selectors, fixed/top-layer painting, and expensive rendering. Reject
unknown constructs rather than relying on browser error recovery. Host-controlled URLs and
namespaced font families/keyframes prevent external requests and collisions. Built-in packages
must pass the same policy; any missing legitimate capability is a shared-contract gap to fix.

The native `theme_css` module now uses `cssparser` and a pinned `lightningcss` AST, not a bespoke
security parser. It bounds raw input, lexical nesting/tokens, rules, output and asset references;
rejects imports/unknown at-rules; and prepares declared portable static asset URLs as dependency
placeholders. It does not prefix selectors, validate asset contents or enable package imports.
Runtime-composed URL values remain subject to the frame's enforced CSP, not a claim of complete
static URL analysis. The parser is a pinned prerelease: reassess adoption when a stable upstream
release is available, and keep the hostile fixtures when upgrading.
Avoid two independently implemented native/browser sanitizers; evaluate sharing the validator via
WASM or an equivalently verifiable normalized representation for phone validation.

If the required CSS freedom cannot be contained by that policy, evaluate a sandboxed iframe with
the actual host control components inside it. That has a larger focus/event/resize contract; do
not silently weaken isolation to avoid it. CSS can still spoof content inside its allowed surface
or consume rendering resources; neither shadow trees nor iframes alone eliminate those risks.

## Package and asset direction

Keep existing JSON imports working unchanged. Introduce a versioned archive contract only after
the validator and renderer boundary have been demonstrated. The archive contains a manifest,
stylesheet and declared local assets, never executable files or HTML. Do not finalize an extension
or advertise a schema-2 authoring API before round-trip tests exist.

Reuse native atomic staging and exact-byte SHA-256 identities. A new archive reference must hash
the **entire exact archive**, not just its inner JSON: changing a font, image or stylesheet must
change the reference digest. Existing schema-1 JSON references keep their current byte identity.
Do not bolt mutable assets onto an unchanged palette digest.

Bound compressed bytes, expanded bytes, entry count, paths, stylesheet complexity, image
dimensions/pixel counts and font bytes.
Reject traversal, duplicate/case-colliding paths, links, undeclared files and nested archives.
Validate formats by parsing, not extensions. Preserve font and asset licenses.

The existing plugin ZIP metadata checks are now shared internally through
`crates/zdeck-plugin-host/src/archive_container.rs`. Archive bytes and entry count bound index
allocation; file/total size caps are checked before decompression. This is container preflight,
**not** CRC/content, CSS, font or image validation. The CSS-only theme archive inspector now
also uses it; both callers still perform mandatory bounded EOF/CRC reads before accepting files.

Serve assets through a bounded, read-only host resolver. Phone access must be authenticated and
must not expose filesystem paths. Validate declarations and content identities on restore and
receipt. CSP changes should name only necessary host sources; never add broad `https:` or `*`.
Expose failures without blocking launch or silently substituting another package digest.

### Asset-bearing archive staging

`theme_asset_archive.rs` adds a separate schema-3 inspector; existing schema-2 imports and exact
identities remain unchanged. Schema 3 declares `{path, kind, license}` assets under `assets/`,
with PNG/JPEG/WebP/TTF/OTF kinds, a 16 MiB whole ZIP, 16 assets (at most four fonts), and
exactly three required root files plus declared STORED asset files. The inspector validates
manifest/profile/CSS references and bounded EOF/CRC reads before returning **encoded inputs**
for the worker. Inspection is not normalization, permission verification, installation or
render readiness. Schema 3 is not accepted by the current picker/store/frontend yet.

`theme_asset_prepare.rs` now assembles a separate version-1 render descriptor (independent of
archive schema 3) and normalized binary outputs. One global preparation slot serializes jobs;
assets run sequentially through the worker and are charged immediately against 32 MiB total
normalized bytes and 8,388,608 pixels. Any failure discards the result. Descriptor JSON is capped
at 768 KiB; its digest hashes the exact serialized bytes and never replaces original ZIP identity.
Caller cancellation detaches the owned job while retaining its slot until completion; the
60-second archive deadline may overrun by one bounded 10-second worker operation. Blocking
inspection has no hard CPU deadline. Seven focused tests cover budgets, descriptor shape,
bindings, mismatched worker results and busy-slot rejection; this is not yet an actual-binary
whole-package integration or rendering test.

The frontend now validates native descriptors with exact field sets, mirrored budgets and
SHA-256 over one owned byte snapshot. `PreparedThemeSurface` loads normalized resources through
a caller-owned loader, checks byte lengths/digests before creating blob URLs, binds only actual
canonical CSS URL tokens (not strings/comments), and revokes URLs on replacement/unmount.
Descriptor or loader-authority changes immediately suppress stale resources. Browser stories
exercise real image/font blob loading, unchanged frame CSP, host-font isolation, failed hashes,
resource switching and revocation. The font story uses an original unnormalized synthetic CFF
fixture: it proves rendering/byte ownership, not an end-to-end native sanitization attestation.
Focused browser checks and a Storybook production build passed locally; native WebViews remain
unverified. These reusable surfaces are not yet connected to the install/store/phone flow.

`theme_asset_store.rs` now persists digest-addressed raw ZIPs and complete prepared generations,
with original/descriptor/resource hash checks, staged writes and existing-object verification.
Readers guard each directory below the native-owned root; publication rejects filesystems without
atomic hard-link creation rather than exposing partially written originals. Identical normalized
assets may share a file but each declaration still counts toward budgets. Eleven focused tests
cover restart round trips, idempotency, corruption, failed staging, Unix symlink parents and
aggregate limits. This is an object layer, not an installation/catalog commit or authorization
boundary. Same-user filesystem races are not eliminated by metadata checks; Windows reparse-point
execution and power-loss durability remain unverified. Catalog quotas, orphan cleanup, leases,
migration and retry/repair remain outstanding.

`theme_asset_catalog.rs` adds an isolated, strict schema-3 catalog transaction layer: objects are
published and verified before its bounded index is committed. Entries preserve exact references,
apply count/byte quotas, and become visibly unavailable when resources are missing/corrupt or
the validator version is stale. Explicit preparation of the same original digest can update its
prepared generation without an id/version conflict. Twelve focused tests cover index/restart,
quotas, failure preservation, stale upgrade and missing-resource behavior. Existing damaged
prepared generations are not automatically repaired; corruption remains visible and unchanged.
The index engine is now unified under `ThemeStore`: `themes.v2.json` is authoritative, and
nonempty legacy `themes.v1.json` catalogs migrate once without changing exact references or
source bytes. The old file remains untouched; a corrupt v2 never falls back to it. Asset-bearing
installation remains dormant until the review/renderer/remote integration and resource gates. Reads have call-scoped access, not a guarantee against
concurrent removal; authenticated routes must check approval/reference status on every request.

The desktop exposes a bounded catalog-summary command and binary descriptor/asset reads, guarded
by the existing main-window/local-origin policy. Reads require the exact committed reference and
current descriptor hint; assets use native-assigned keys, not paths or digest-only capabilities.
The existing `theme_list` wire contract remains unchanged. The desktop Settings catalog now reads
this summary through `ThemeAdapter.summary()` and hydrates exact legacy sources or prepared
descriptors with `hydrateNativeThemeCatalog`; adapters without `summary()` still fall back to
`theme_list`. Pending and unavailable rows keep their known package/meta, only ready rows can be
applied, and a failed refresh drops ready rows to unavailable rather than rendering uncertain
native resources. Authenticated phone-route integration remains in progress; these commands
alone do not enable schema-3 installation or demonstrate native-WebView behavior.

The dormant `theme_asset_review.rs` inbox captures one bounded archive and prepared result behind
an expiring 128-bit review ID. Preview reads require that live ID and descriptor hint; explicit
Install uses the captured bytes and never applies a deck. Preparation cancellation clears only
its own slot, and accepted installs finish in an owned task with failure/expiry cleanup. Thirteen
focused tests cover identities, expiry, stale completion, cancellation, explicit install and retry.
The inbox has no registered commands, picker or AppState integration yet; full native
picker-to-preparation and three-OS verification remain outstanding.

Authenticated phone resource GET routes now serve exact prepared descriptors and normalized
assets only to approved devices whose current saved deck references that exact package. Device
approval and deck ownership are rechecked after disk reads; section references count, Trash does
not. Responses are same-origin, non-cacheable and MIME-restricted. Loopback HTTP tests cover
pairing/approval, cross-site rejection, exact bytes, stale or unreferenced resources, missing
assets, revoke and stop. Two request-preparation slots do not cap total transfer memory, and bytes
already handed off cannot be recalled. The phone resource client bounds streaming reads, pins
exact reference/hint metadata and verifies descriptors before supplying assets to the renderer.
Rejected bodies are cancelled, and requests cannot select another origin or follow redirects.
Twenty focused client tests and the complete 600-test unit suite pass; this is not real-phone
evidence. The routes do not activate schema-3 installation.

Mixed catalogs now have exact-reference legacy reads plus metadata-only `preparedThemes` snapshot
hints. A corrupt or missing row leaves other usable definitions available; overall appearance
budgets and final-snapshot overflow clear both optional arrays without losing deck/revision data.
The TypeScript wire layer validates shared hints, rejects cross-format identity collisions and
clears obsolete hints on hintless snapshots or authorization loss. Desktop and phone runtime
hydration now supply verified descriptors and stable loaders to the shared isolated renderer.
Pending/failed assets keep trusted controls available; phone descriptor failures have explicit
retry. Browser coverage checks polling stability, stale completion, authority loss, desktop catalog
races and unavailable-row recovery. Latest checks: 631 unit tests, 206 browser stories, typecheck
and production build. These checks do not establish native-WebView or real-phone parity.

The `theme_asset_pipeline` example and integration test exercise the public native review,
preparation, explicit installation, store reopening and exact resource-read APIs on macOS. The
example supports the same hidden worker gate so normalization invokes worker processes rather
than the test executable. Its original synthetic MIT CFF and PNG fixture preserves whole-ZIP
identity; normalized PNG/OTF hashes are checked after store reopening. Stale hints, missing keys
and legacy-source fallback are refused. This is an example-binary pipeline, not the shipped GUI,
actual Tauri IPC, a full process restart or frontend/phone delivery. Windows/Linux remain unrun.

Next integration keeps original ZIPs in native storage and serves separate normalized resources;
it must not enlarge base64 catalog entries or send fonts/images in deck/socket snapshots.
Original whole-ZIP identity remains distinct from normalized resource hashes. Resource serving
must require device approval and an exact active-deck reference, not the public static frontend
asset provider. Native reviews must capture bytes once and retain explicit Install then Use.

## Asset preparation — native boundaries, not import support

The focused asset probes established a feasible normalization path on Darwin arm64 with Rust
1.100.0. Native raster preparation is now implemented in `theme_image.rs` using pinned
`image 0.25.10` with only PNG/JPEG/WebP features. Its 13 tests cover real static decodes,
alpha/16-bit conversion, declared-format mismatches, metadata removal, animation rejection,
header-based JPEG/WebP/PNG limits and output-writer overflow. Fixed limits are 8 MiB input,
4096 per axis, 4,194,304 pixels, 64 MiB decoder output and 32 MiB canonical PNG output.
It preserves stored pixel orientation (ignores EXIF orientation), keeps high bytes of 16-bit
channels and applies no color-management transform. These are explicit initial policies,
not a claim of photographic color/orientation fidelity.

`theme_font.rs` now prepares standalone TTF/OTF through a source-pinned OTS 9.3.0 integration
under `vendor/fontsan` (2 MiB input, 4 MiB seekable output). Only rewritten SFNT bytes escape;
compressed fonts and collections are rejected before FFI. Eight tests cover the existing OFL
Geist variable font, original MIT geometric CFF/CFF2 fixtures, malformed inputs and bounded
seek/write failure with partial-output discard. CFF2 variable-axis rendering remains untested.
The upstream `fontsan 0.7.0` wrapper still embeds older OTS; this is an explicitly zDeck-maintained
source update with preserved notices, not a claim of a newer upstream release.

These APIs are **not wired to hostile archive imports**: archives still require `assets: []`.
`theme_asset_worker.rs` now runs preparation in a child copy of the compiled application,
through a hidden CLI gate before GUI initialization. Pipes are bounded, requests have a
10-second deadline, failures kill/reap the child, and only completed normalized output with a
host-derived MIME is returned. Five parent tests cover protocol checks, EOF completion,
oversized-output cancellation and timeout cleanup; five actual-binary tests cover all three
raster kinds, Geist, original CFF/CFF2, rejected inputs and malformed CLI arguments.
This contains decoder crashes and wall-time stalls, **not** whole-process memory or system
resource consumption, and is not a sandbox. Aggregate budgets, authenticated delivery and
cross-platform/native verification remain activation gates. A new three-OS library-MSRV workflow is configured, not
executed evidence of Windows/Linux/MSRV compatibility. The remaining design decisions are:

- **Static rasters:** `image 0.25.10`, with only PNG/JPEG/WebP enabled. Apply encoded-byte,
  dimension, checked pixel-product, decoded/output and aggregate budgets, reject animation,
  fully decode and re-encode to metadata-free PNG. Never deliver the original rejected or
  partially decoded source to a WebView. Choose explicit orientation/color handling with fixtures.
- **Fonts:** initially standalone TTF/OTF rewritten by current OpenType Sanitizer **9.3.0**.
  `ttf-parser 0.25.1` can inspect metadata but is **not** a sanitizer: optional/lazy tables mean
  successful parsing or default-glyph traversal does not clear all renderer inputs.
  Released `fontsan 0.7.0` bundles OTS 9.2.0; the local source snapshot instead pins 9.3.0.
  Maintaining that snapshot and proving C++ linking on all three OSes remain release obligations.
- **Compressed fonts:** defer runtime WOFF/WOFF2/collections. `wuff 0.2.10` successfully converted
  the fixed Chicago WOFF2 offline (11,008 → 27,252 bytes); OTS rewrote it to 27,448 bytes.
  Two local conversions matched, but cross-platform reproducibility and visual fidelity remain
  unverified. Do not create a trusted-built-in runtime bypass for compressed fonts.
- **Memory/CPU:** decoder allocation limits and bounded output writers are not hard whole-process
  caps. Probes confirmed direct JPEG/WebP supplied-buffer decoding can succeed with `max_alloc=0`.
  WOFF2 reconstruction and OTS have intermediate allocations outside an output cap. Crash/timeout
  isolation and any claimed hard resource enforcement need separate three-OS verification;
  `spawn_blocking` or merely spawning a process supplies neither a sandbox nor such a cap.
- **Macintosh font rights:** the parsed Chicago copyright says “4.1 (c)1990-92 by Richard A. Ware.
  All Rights Reserved.” The system.css MIT notice does not alone establish asset-specific rights.
  Resolve provenance/permission or select a clearly licensed replacement before distributing a
  new package. Preserve existing notices; do not infer that conversion clears the font.

Serve only prepared PNG/SFNT bytes with authoritative MIME and an output digest/validator-version
identity. Retain the **original whole-archive digest** as package identity; normalization must not
silently substitute another package reference. The same pipeline must serve built-ins and imports.

Sources: [image limits](https://docs.rs/image/0.25.10/image/struct.Limits.html),
[ttf-parser](https://docs.rs/ttf-parser/0.25.1/ttf_parser/struct.Face.html#method.parse),
[wuff](https://docs.rs/wuff/0.2.10/wuff/),
[fontsan 0.7.0](https://github.com/servo/fontsan/releases/tag/v0.7.0),
[OTS 9.3.0](https://github.com/khaledhosny/ots/releases/tag/v9.3.0), and the existing local font notices.
Rust 1.89, Windows/Linux builds, native WebViews, real-phone delivery, adversarial/fuzz coverage,
resource enforcement and font redistribution clearance remain unverified.

## Reproducible boundary experiment

```bash
CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
  npm run theme:boundary-check
```

This browser-only check serves a test document with the current desktop production CSP as an
actual response header, then exercises a same-origin iframe with `sandbox="allow-same-origin"`
(and **no** `allow-scripts`) plus a stricter child CSP. Styles are inserted with `textContent`.
It checks that hostile selectors/fixed painting do not reach the parent, frame scripts remain
blocked, parent-owned button handlers work, and resource requests fail CSP before reaching
network interception. The child meta policy is the resource barrier: the test includes same-origin
image/stylesheet requests the parent header alone would permit. The header comparison tests
inherited restrictions on blob fonts, not a claim that the header alone isolates package CSS.
Test traffic is intercepted if policy enforcement fails. Frame paint/style checks are regressions
for the browser's document boundary, not a proof against every possible CSS/browser attack.

Current local Brave evidence: containment and parent handlers work, but the existing production
CSP blocks a packaged blob font. A candidate policy adding only `font-src 'self' blob:` loads the
bundled ChicagoFLF fixture while still blocking external requests and scripts. The script tests
that candidate without changing app CSP or enabling imports.

With local Storybook running, add the real-control checks:

```bash
npm run storybook
# In another terminal (also works against a locally served storybook:build output):
npm run theme:boundary-check -- --storybook-url http://127.0.0.1:6006/
```

`ThemeSurfaceExperiment.stories.tsx` renders the actual `ControlTile` and `Dropdown` components
through host-owned React portals in script-disabled frames. The additional Playwright checks use
real keyboard/pointer input: five built-ins and local fonts, button callbacks, range keys, Glass
vertical dragging, dropdown Arrow/Home/End navigation, Enter/Space selection, Escape from a menu
row, outside-click and tile pointer reordering. They also verify hostile CSS cannot style or paint over the parent sample, and that
blocked resource requests never reach network interception. These checks pass against both dev
Storybook and its static build in local Brave.

The experiment required intrinsic control operations to use their owning document/window:
dropdown focus, hit testing, viewport sizing and outside-click listeners cannot assume the parent
document. Storybook tests alone do not run the real-input Playwright checks; run the separate command above.
Cross-frame section reordering, editor-level shortcuts, automatic frame sizing, touch-pointer input
and phone integration still need explicit tests. Package styling may intentionally replace fonts
inside its own frame; it must not replace parent or neighboring-frame fonts. These results are not
native WebView, real-phone,
full CSS security or rendering-performance verification; no imported stylesheet is enabled.

## Implementation gates

1. Separate trusted chrome from themed surfaces without changing the five existing appearances.
   Test settings/install/setup styling and mixed-section isolation.
2. Implement the parser/policy and archive/resource validation with hostile fixtures before any
   external stylesheet reaches a renderer. Choose documented budgets using real built-in assets.
3. Implement the shared surface renderer and public presentation data. Audit shadow retargeting,
   `document.activeElement`, document-level listeners, pointer capture, section drag/drop and menus.
4. Migrate **all five built-ins** into packages using that exact path, preserving IDs, decks,
   geometry, fonts, licenses, fallback behavior and the standard sample fixture. Remove the old
   privileged appearance rules and name-based interaction branches after fidelity tests pass.
5. Add expressive external import/preview/install/removal and authenticated offline phone assets,
   preserving exact references and schema-1 compatibility. Update registry validation and links
   only for package types the desktop actually accepts.
6. Verify actual packaged macOS, Windows and Linux WebViews and phone browsers: CSP/network denial,
   containment, fonts, mixed sections, reduced motion/transparency, forced colors, keyboard/focus,
   Glass pointer math, long labels and 320/390px layouts. Browser tests are not native parity.

Do not mark this work complete while a built-in requires private CSS/geometry or third-party
styles/assets bypass validation. Until these gates are met, describe current themes as bounded
palette packages, not unrestricted third-party theming.

The production frame permits sandbox scripts for WebKit host callbacks, but explicitly blocks document scripts with CSP. Package input remains validated CSS inserted as text, never HTML or code; same-origin executable XSS would compromise this boundary. Run `node scripts/theme-frame-security-check.mjs` for the WebKit and Brave boundary regression.
