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
  on section/phone/preview surfaces, and the editor backdrop is limited to `.deck-sections`, not
  transparent trusted chrome. Unit and browser regressions cover this foundation; it is **not**
  the stylesheet isolation boundary required for expressive packages.
- `controlGeometry` and Glass slider orientation are currently keyed to the built-in name. Replace
  that branching with validated package presentation data shared by all appearances. CSS must not
  rotate a slider while input/ARIA still assumes a different axis.
- Editor, local phone and authenticated remote phone resolve themes separately through the shared
  `ResolvedTheme` contract. Mixed sections must remain independent in all three.
- Schema-1 packages are capped at 16 KiB, the native catalog at 256 KiB, and phone theme delivery at
  128 KiB. Fonts/images require a separate bounded asset pipeline, not base64 stuffed into snapshots.

## Proposed boundary

Use a shadow tree per themed surface, with host-owned containment and an immutable shared control
stylesheet. Keep settings, dialogs, editor actions and other trusted UI outside that tree. Package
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

Use a maintained Rust CSS AST implementation (evaluate `lightningcss` or `cssparser`/`selectors`),
not a bespoke security parser. Parser adoption still requires the policy and adversarial tests.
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

Reuse native atomic staging and exact-byte SHA-256 identities. Bound compressed bytes, expanded
bytes, entry count, paths, stylesheet AST complexity, image dimensions/pixel counts and font bytes.
Reject traversal, duplicate/case-colliding paths, links, undeclared files and nested archives.
Validate formats by parsing, not extensions. Preserve font and asset licenses.

Serve assets through a bounded, read-only host resolver. Phone access must be authenticated and
must not expose filesystem paths. Validate declarations and content identities on restore and
receipt. CSP changes should name only necessary host sources; never add broad `https:` or `*`.
Expose failures without blocking launch or silently substituting another package digest.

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
