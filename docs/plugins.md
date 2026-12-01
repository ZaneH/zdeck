# Process plugins: SDK, Spotify and Home Assistant

## Implemented vs planned

Implemented: MIT-licensed JavaScript/TypeScript and Python SDKs, protocol v1, typed author examples, Rust process host shared by desktop and phone, local plugin-folder discovery, Node and Python detection, explicit trust/enable controls, generic deck actions, opt-in host-mediated settings backed by the OS credential store, a macOS Spotify reference plugin, and a cross-platform Home Assistant REST plugin. Local `.zdx` ZIP installation through native drop/file picker is available (unreleased), with review before installing disabled and untrusted. See [the local archive contract, limits and verification gaps](zdx.md). The **Install from…** menu also offers a build-configured external registry website (unavailable until configured; see [setup](zdx.md#registry-website-menu)). Native registry links now validate ID/exact version and report signed resolution unavailable; see [the implemented boundary and release prerequisites](registry-handoff.md). There is no runtime bundling, remote archive installation, automatic download/update, or marketplace. Trust is remembered for each exact installed package; enabled intent is also remembered for that exact trusted fingerprint. The existing default-MPRIS media action is separate from Spotify. `docs/protocol.md` describes the phone protocol, not this stdio protocol.

The JavaScript/TypeScript SDK is plain ESM JavaScript plus `.d.ts`, with explicit package exports and no dependencies or build scripts. An **installed Node.js >=22.18.0** is required, including for Spotify; npm distribution is not end-user runtime distribution. Node >=22.18 runs the included `.ts` example using native type stripping, not typechecking. No `tsc` is required to pack, run or test. Consumers using a TypeScript compiler supply their usual Node types. This preview was exercised on Node 26.12.1; the declared minimum was selected for stable built-in type stripping but was not separately exercised here.

## Install Spotify in the desktop app

For JavaScript/TypeScript plugins, Node.js **22.18.0 or newer** must be installed. Python plugins instead require **Python 3.10 or newer**, detected independently; they do not require Node. See the [Python SDK quickstart](../packages/plugin-sdk-python/README.md) for a self-contained example and distribution layout. Desktop Settings detects it using PATH and common runtime locations, including Homebrew locations used by macOS apps launched from Finder. No Node path entry is required. If Node is missing or too old, install a supported version and choose **Refresh**.

For developers distributing the included plugin, build the app first, then prepare the self-contained plugin folder:

```sh
npm run build
npm run plugin:package:spotify
```

The result is `dist/plugins/spotify/`, including the SDK runtime and licenses. A later frontend build can clear `dist`, so package after building. Distribute the **complete folder**; copying `plugins/spotify` directly from the source tree is not a supported installation. The source dependency now pins the published SDK version `0.1.0`; the generated folder includes real SDK files and version-only metadata, so recipients do not need npm or a repository checkout. Nothing is published, installed or enabled by the packaging command.

For local archive users, build the app then package with `npm run plugin:zdx:spotify` (or `npm run plugin:zdx:home-assistant`). In desktop **Settings → Integrations → External plugins**, choose **Install from… → Local .zdx**, or drop one local archive onto the desktop window. Review its identity, runtime and local unsigned provenance; choose **Install disabled**, then trust and enable separately. Existing IDs are refused; disable and explicitly uninstall first to replace one. See [the `.zdx` guide](zdx.md) for the canonical root layout and security limits.

The complete-folder method is also supported:

1. Open desktop **Settings → External plugins → Open plugin folder**.
2. Copy the complete `spotify` folder into `~/.config/zdeck/plugins/` (Linux honors an absolute `XDG_CONFIG_HOME`). The files should include `plugins/spotify/manifest.json` and `plugins/spotify/main.js`, without an extra nested folder.
3. Choose **Refresh**. Find the Spotify row and choose **Enable**. A confirmation dialog explains that the plugin runs as a separate process that is **not a sandbox** and can reach your user-level files, network and OS permissions; choose **Trust and enable** to continue or **Cancel**. Enabling starts the process and reads its description only—not Spotify state or playback.
4. Open Spotify manually. Expand the row’s **Actions and last read state** and choose **Read state** when ready to request macOS Automation consent. Track information is the last successful read, not a live background feed.
5. Use **Add control → Plugins** to add an action, configure its integer arguments in the Inspector, and deliberately run it. Saved controls can also be executed from the authenticated paired phone; phone requests cannot specify executable paths or arbitrary plugin arguments. Preview remains simulated.

Refresh only discovers metadata and probes Node/Python; it never enables a plugin. Invalid/incompatible folders are shown with a reason. Folder names must match manifest IDs; folder and entrypoint symlinks are rejected. Discovery lists every direct plugin folder; there is no fixed folder-count cap. The runtime paths and plugin directory are read-only setup details, not routine inputs.

Each row has its own status, busy/error state, trust flow and **Disable** action; disabling or failing one plugin does not disconnect another. All healthy enabled manifests contribute actions to the action library, and a saved control always uses its own plugin ID. **Trust is persisted in normal app settings for each exact installed package**, keyed to a bounded, symlink-safe fingerprint of its manifest, entrypoint and bundled dependencies. Re-enabling an unchanged, disabled package does not ask again; changing any package file revokes trust and asks again. Corrupt or missing trust data never blocks launch. Enabled intent is stored alongside trust in `plugin-trust.v1.json`, bound independently to the exact trusted fingerprint. Native startup restores in the background without delaying the app window, making one attempt for each unchanged trusted package; a changed package is never restored, even if its new bytes have subsequently been trusted. Explicitly enable the new package to save its new identity. Disable and reversible uninstall persist OFF. For a stopped plugin, the row menu's **Disable on next launch** clears saved enablement without needing a successful reconnect. Settings write failures remain visible; disable still stops the current process if saving fails, but restoration may remain enabled until saving succeeds. Missing or corrupt preferences mean nothing is restored and never prevent launch. Startup restore errors are shown on the first catalog load; refresh the catalog to manage plugins after acknowledging the error. A runtime concurrency limit bounds simultaneously running plugin processes; when it is reached, enabling reports the capacity clearly instead of silently skipping. Outside that single native startup restore pass, nothing automatically reconnects or enables; restoration never reads state, polls or replays an action. Plugins run with your user-level OS permissions, **not in a sandbox**. Never install code you do not trust. No npm commands or dependency installation are required for recipients of the prepared folder.

Use the row’s keyboard-accessible **⋯** menu for **Diagnostics** or **Uninstall…**, including invalid SDK installations with a valid folder ID. Diagnostics inspect local installation checks without executing a plugin or reading media state. SDK symlinks and source/developer npm layouts are not distribution installations: copy the complete prepared folder, including its real `node_modules/@zdeck/plugin-sdk` files. Do not suggest or run `npm install` as a repair for a distributed plugin; the separate developer workflow below is not an end-user installation method. Untrusted diagnostic text is replaced with bounded local guidance.

**Uninstall…** first asks for confirmation. Confirming stops only that plugin, removes it from the catalog, forgets its saved trust, and moves the folder to `~/.config/zdeck/plugin-backups` (the corresponding configured location on Linux), rather than permanently deleting it. Recover a backup manually into the plugin directory, Refresh and trust it again. Saved deck buttons are preserved but cannot run while their plugin is absent. Neither diagnostics nor uninstall runs automatically.

Desktop startup requests `plugin_catalog` and cached `plugin_snapshots` only. Native lifecycle operations `plugin_enable`, `plugin_disconnect`, `plugin_snapshot`, `plugin_state`, `plugin_diagnostics` and `plugin_uninstall` take `{pluginId}`; execute additionally takes `{actionId,args}`. Snapshot-map keys must match manifest IDs. No operation can redirect a saved action to a different enabled plugin.

Deck schema v2 stores only plugin IDs, action IDs and bounded integer/boolean arguments—not launch paths, connection settings or secrets. Valid v1 decks migrate in memory; migration alone does not rewrite stored data. A later explicit edit/save writes v2. The native filename remains `deck.v1.json`; older app versions cannot read the new schema.

## Stock Quotes: external no-key plugin (unreleased)

Stock Quotes lives in `plugins/stock-quotes`, not in the built-in action library.
Build the app, then run `npm run plugin:zdx:stock-quotes` for a self-contained
`dist/plugins/stock-quotes.zdx` (or `npm run plugin:package:stock-quotes` for a
complete folder). Local archive installation uses the same disabled/untrusted
review flow as other plugins. The registry catalogue entry remains in development
until an authorized signed release, immutable hosting and native QA are complete.

Trust the package, load its settings, enter up to ten comma-separated Yahoo Finance
tickers (`AAPL, MSFT`; blank uses `AAPL`), Apply, Enable and Read state. Add a
**Stock price (may be delayed)** or **Stock daily change (%)** value and choose its
ticker in the existing Inspector dropdown. The existing OS credential-store settings
path persists the list; the deck stores only deterministic numeric bindings.
Reordering or restarting does not retarget a saved stock tile.

The plugin uses Yahoo's unofficial no-key HTTPS chart endpoint. Quotes are
regular-session, possibly delayed, with source market timestamps and currencies;
not live trading or after-hours prices. Refresh is deliberate, with a 30-second
cache and no background polling/retries. Each unavailable ticker loses its
observation without stopping other tickers. No network access happens on enable
or configure. See the [plugin README](../plugins/stock-quotes/README.md) for setup,
provider terms, limits, privacy and release gaps. No remote autocomplete, new
frontend component, dependency or protocol extension was added. Fake tests run
with `npm run plugin:test:stock-quotes`; three-OS CI is configured but native
Windows/macOS/Linux installation and rendering still require verification.

## Home Assistant: first usable slice

Package offline with `npm run plugin:package:home-assistant` **after** `npm run build`.
Copy the complete `dist/plugins/home-assistant/` folder into the plugin directory;
no dependency installation is needed. This requires the updated app and bundled
SDK from this checkout, **not** the published npm SDK 0.1.0.

1. Refresh the catalog, choose Enable, review the package and choose **Trust package**.
   Settings-declaring plugins are trusted separately from enabling.
2. Expand **Connection settings → Load settings**. Enter one origin-only Home
   Assistant URL and a long-lived access token created in Home Assistant's user
   profile security settings. **Apply settings** saves immediately without a
   connection or device command. Use trusted HTTPS where possible: HTTP sends
   bearer tokens unencrypted and is restricted to local addresses/hostnames.
   TLS verification is never disabled; configure a trusted certificate separately.
3. Choose **Enable**, then **Read state** to discover lights, switches and temperature readings. Enabling
   only describes/configures the plugin, including on restart; it sends no HA requests.
4. Add **Power** (observed-state toggle by default), **Brightness**, **Light / switch state**, or **Temperature** from Plugins. Select an entity in the Inspector. For explicit power setters choose **Presentation → Button (fixed on/off)**, then **On press → Turn on / Turn off**. Existing saved buttons retain fixed semantics. Read-only values are separate bindings, never executable actions. Brightness 0 sends turn_off; no arbitrary service builder is exposed.
5. Disable before editing settings. Use the secret's **Forget** button to remove
   the saved token; the token is never read back into the form. Forget does not
   revoke the token at Home Assistant—revoke it there too when appropriate.
   Uninstall preserves secure settings, so use Forget before uninstalling if you
   want to remove the token from this computer.

State and availability are last observed, not live; unavailable, missing, renamed
or unsupported entities cannot run. Every enable/restart requires an explicit
successful Read state before an action can be sent, including via the phone.
Numeric bindings are deterministic origin/entity-ID hashes, not discovery indices;
changing the configured origin invalidates old bindings. They survive deck
export/import and discovery reorder.
See the [plugin README](../plugins/home-assistant/README.md) for binding limitations,
discovery caps, readback semantics and setup details. Service delivery is never
retried. A failed/mismatched post-action observation is an uncertain outcome;
the process stops, requiring explicit re-enable and a read before deciding whether
to issue another action. No state polling occurs outside an intentional read/action.

The implementation uses documented [REST endpoints](https://developers.home-assistant.io/docs/api/rest/),
[Bearer long-lived tokens](https://developers.home-assistant.io/docs/auth_api/),
and [light color-mode/brightness semantics](https://developers.home-assistant.io/docs/core/entity/light/).
All API checks use fakes or local owned fixtures. Live HA, physical devices,
real credential stores and signed native behavior on Windows/macOS/Linux remain
unverified; browser checks are not native three-OS verification.

## Opt-in settings and selections (unreleased protocol-v1 extension)

A manifest may declare `settings`, a map of at most four identifier keys to
`{type: "text" | "secret", label: "1–80 character label"}`. The SDK and Rust host
accept at most 2048 UTF-8 bytes per setting. Native persistence additionally caps
the entire typed text/secret storage envelope at 2400 UTF-16 bytes to fit the smallest supported OS
credential-store envelope. Unknown keys and wrong types are rejected. Settings
are separate from action arguments; no imported metadata can fetch arbitrary
credentials, choose a process, execute commands or invoke actions.

Only plugins declaring settings get a settings form. Native IPC exposes
`plugin_settings_load({pluginId}) → {values,secretConfigured}` (text values and
secret-presence booleans only), `plugin_settings_save({pluginId,values,secrets})`
(omitted secrets unchanged), and `plugin_settings_forget({pluginId,key})` for a
declared secret. All operations revalidate current package trust and schema.
Values are saved in the OS credential store, not package/deck files, browser
storage, exports or logs; no plaintext fallback. Storage failures stay visible
without blocking app launch. Saved values belong to a plugin ID and may be
provided to a changed package only after explicit trust for its new fingerprint.
Explicit enabled intent retains the existing exact-package restart checks.

The host first checks `describe` against the installed manifest, then sends one
`configure` frame containing exactly the declared string settings over private
stdin. The plugin's configure handler performs validation only; it must not issue
actions. The SDK discards its return value and acknowledges with exactly
`{protocolVersion:1,id,type:"result",state:{}}`; settings never enter the session
snapshot. State/execute are refused until configured. Failure stops the host;
settings are never automatically resent to retry an action. A failed
reconfiguration invalidates earlier configuration in both SDKs. Settings data is
typed in secure storage, so a later secret→text schema change cannot expose a
stored token through the form. Corrupt stored settings fail closed; the secret's
Forget recovery action clears the damaged plugin record with a visible warning. Plugins remain
trusted unsandboxed processes: this mechanism is not a security boundary against
malicious plugin code.

`choicesKey` refers to a state array of at most 256 unique bounded
`{value: safeInteger, label: nonemptyStringUpTo320, available: boolean}` objects, optionally with `description` (1–320 characters) and `observation: {value: boolean | finiteSafeNumber | null, unit: stringUpTo24, observedAtMs: positiveSafeInteger}`. Unknown fields are rejected by the UI; remote snapshots project only these display fields.
Values must be unique and inside the field's integer bounds. The app renders
these as shared dropdowns and fails closed for malformed/missing/unavailable
selections. The plugin must independently validate the saved binding immediately
before sending a command. Selection labels are display data, never executable
metadata. No deck-schema extension or arbitrary string arguments were added.

Compatibility: old manifests and three original request types are unchanged in
TS, Python and Rust. Older apps/SDKs deliberately reject the new optional fields
rather than silently dropping them. Ship the updated app and complete bundled
SDK together; protocol number 1 alone does not advertise extension support.
The published 0.1.0 artifact has not been changed or republished.

## Selected observations and read-only values (unreleased)

Boolean `control: {stateKey, entityKey?}` still supports the original top-level boolean when `entityKey` is absent. When present, `entityKey` must name an integer field whose `choicesKey` equals `stateKey`. The observed boolean comes from the selected choice's `observation.value`, not a saved argument or truthiness. Unknown/unavailable readings block toggles. New boolean controls default to toggle-switch; old controls with omitted/button presentation keep fixed arguments.

Optional manifest `values` contains at most 32 `{id,title,config,stateKey,entityKey}` read-only bindings. Each has exactly one integer choices field, matching `stateKey` and `entityKey`, and no writable control metadata. IDs share the action namespace so ambiguity is rejected in TS, Python and Rust. Value IDs are **not** actions: `execute` rejects them before a handler is called. The existing state request reads them without sending a command. Deck v3 uses `presentation: "value"`, the plugin ID, the binding ID in the historical `pluginAction` slot, and the selected numeric `pluginArgs`. Native action validation rejects value presentations even when disconnected; the UI cannot turn them into a button presentation. No secrets, launch paths or observations persist in the deck.

HA values use timestamped snapshots with deliberate refresh, no automatic polling. Dashboard Refresh observes the instance without arming controls; phone refresh is authenticated `GET /api/v1/readings/{savedControlId}`, separately rate-limited through the existing per-device request budget, with one bounded dispatcher read at a time. It resolves a read-only saved binding, not a caller-supplied service or plugin. Cached socket/deck snapshots never trigger network observations. Failure retains no false freshness and the existing wire-error/session-stop rule remains. See the plugin README for temperature units, limits and concurrent-client toggle semantics. Older apps/SDKs reject these optional extensions; ship the matching app, phone assets and bundled SDK together. No published SDK artifact was changed.

## Customize control icons

Select a control in the editor and expand **Icon** in the Inspector. Choose any built-in icon, or an icon supplied by an enabled plugin, regardless of the control's action. The picker groups built-ins by category and plugin icons by **plugin ID / category**; search matches icons, plugins and categories. **Use action default** removes the override. Changing a label or action preserves an explicitly chosen icon.

Plugin authors can add optional `icons: [{ id, title, category, src }]` to the manifest. Sources are embedded base64 PNG, JPEG, WebP, GIF or SVG data URLs, not paths or network URLs. Each source is limited to 8192 characters, with at most 32 icons and the existing 16 KiB total manifest budget. SVGs render as images, not executable page markup; unreadable images fall back to the action icon. A plugin can also declare one optional `icon` string for its own row thumbnail in Settings; it uses the same bounded embedded-image validation and a generic fallback when absent. See `packages/plugin-sdk/README.md` and the typed hello example for the exact schema and encoding example. This SDK addition is **unreleased** and requires the updated SDK and app, not the published 0.1.0 package. Static `manifest.json` and runtime `describe` metadata must match.

Deck v2 now accepts optional per-control `icon` overrides: `{ type: "builtin", name }` or `{ type: "image", src }`. Image data is copied into the deck so it remains available after disabling/uninstalling a plugin and on the paired phone, without new asset endpoints or plugin execution. Existing decks without icons load unchanged. Older app versions reject decks containing overrides; remove overrides before opening such a deck in an older app. The native deck-file budget remains 256 KiB, so keep image icons compact; exceeding it rejects a save without overwriting the previous file.

This implementation uses portable browser image rendering and the same validation on Windows, macOS and Linux; it introduces no OS-specific image paths or permission requirements. Actual native/webview verification on all three platforms is still required before release.

## Develop the Spotify source plugin

`@zdeck/plugin-sdk@0.1.0` is published on the public npm registry. The reference plugin now pins that exact version:

```sh
npm install --prefix plugins/spotify --ignore-scripts --no-audit --no-fund
printf '{"protocolVersion":1,"id":"dev","type":"describe"}\n' | node plugins/spotify/main.js
```

The lockfile records the public registry tarball and its integrity, not a local `file:` resolution or `link: true`. npm installs the SDK as a real directory; no sibling SDK source tree is required. The plugin-only `.npmrc` retains `install-links=true` for intentional local-file experiments, but normal development uses the registry version. Offline tests substitute a local SDK only inside isolated temporary fixtures.

Running this command updates dependency-managed files in the repository plugin, not a separate installed `~/.config` copy. Older installed source metadata or SDK symlinks are not automatically repaired. The desktop catalog continues to reject symlinks; replace an old installation with the complete packaged artifact after reviewing/backing it up.

The request above is **describe only**, with no Spotify access or Automation prompt. Use `npm run plugin:package:spotify` for installation or distribution: it copies SDK runtime files directly from the repository's SDK source and records the bundled version. Recipients run **no npm install**. The source `.npmrc` and lockfile are not distributed.

## SDK author quickstart (local artifact, no dependency install)

From the repository root, on macOS or a Unix development machine with Node, npm and tar:

```sh
REPO="$PWD"
WORK="$(mktemp -d)"
(cd packages/plugin-sdk && npm pack --ignore-scripts --pack-destination "$WORK")
mkdir -p "$WORK/node_modules/@zdeck/plugin-sdk"
tar -xzf "$WORK/zdeck-plugin-sdk-0.1.0.tgz" --strip-components=1 \
  -C "$WORK/node_modules/@zdeck/plugin-sdk"
cp "$WORK/node_modules/@zdeck/plugin-sdk/examples/hello.ts" "$WORK/hello.ts"
printf '{"protocolVersion":1,"id":"d1","type":"describe"}\n{"protocolVersion":1,"id":"a1","type":"execute","action":"increment","args":{}}\n{"protocolVersion":1,"id":"s1","type":"state"}\n' \
  | (cd "$WORK" && node hello.ts)
```

Expect three JSONL results: the `hello` manifest, `{ "count": 1 }`, then the same state. EOF ends the process. The SDK is also published as `@zdeck/plugin-sdk@0.1.0`. This local-tarball workflow deliberately avoids npm lifecycle scripts and registry access, and can be used to test reviewed SDK source changes before a future release.

To stage Spotify against the same public package (no relative SDK-source imports), copy only runtime files, not development `node_modules` or the source lockfile:

```sh
mkdir -p "$WORK/spotify"
cp "$REPO/plugins/spotify/main.js" "$REPO/plugins/spotify/spotify.js" \
  "$REPO/plugins/spotify/manifest.json" "$REPO/plugins/spotify/package.json" "$WORK/spotify/"
printf '{"protocolVersion":1,"id":"d1","type":"describe"}\n' \
  | (cd "$WORK" && node spotify/main.js)
```

`describe` does not touch Spotify or request permissions. Do not send `state` or `execute` unless you intentionally want to access the installed application. The desktop host detects the appropriate runtime and launches the installed folder's fixed `main.js` or `main.py` entrypoint without a shell. Exactly one is allowed; the runtime is inferred locally from that filename, never supplied by a manifest. Python runs with `-E -s -B`, ignoring Python environment overrides and user-site packages and preventing bytecode writes that would revoke package trust. Desktop plugin enabling uses catalog discovery and the validated fixed entrypoint; no manual runtime/entrypoint launch IPC is exposed. The manifest contains **no executable details**. Never accept executable paths from remote requests, deck imports or manifests.

### Verification

Python SDK: `(cd packages/plugin-sdk-python && python3 -B -m unittest discover -s tests -v)` (use `python` on Windows). These tests include validation parity against the TypeScript SDK and a self-contained consumer, and need installed Node for the parity check. `cargo test --locked --manifest-path crates/zdeck-plugin-host/Cargo.toml` also tests real Python discovery/launch, execution, trust, restart restoration, disable persistence and fingerprint stability; install Python 3.10+ as well as Node for that suite. No external application is controlled. See the [Python SDK API and safety contract](../packages/plugin-sdk-python/README.md).

```sh
(cd packages/plugin-sdk && npm test)
```

This runs the SDK suite locally, then `npm pack --ignore-scripts` into a fresh temporary directory, checks its exact file allowlist, extracts it, and uses `node --test` to run SDK and Spotify fake-runner suites against the **packed public import**. It also runs the TypeScript quickstart and Spotify `describe` as real child processes. Only Node built-ins and local npm/tar are used. No publishing, dependency installation, live Spotify call or permission prompt is part of the tests. Temporary artifacts are removed after the check.

## SDK publication (maintainer only; 0.1.0 published)

The package remains `@zdeck/plugin-sdk@0.1.0`, ESM-only, MIT-licensed, with no runtime dependencies. Public access is configured in `packages/plugin-sdk/package.json`; the public runtime, declarations, typed example, README and license are the only packed files.

Version **0.1.0** has been published and verified against the public registry. Its integrity is `sha512-6TrAo35L2qjpfnlIIWsM3s2oXOYkOey7kb5yOkdjaSdUrnAqpbflgWqaQaB0RJxkEEspvXxlcoOjRHfPeQF4Zg==` and SHA-1 is `9a4f090bc79f961897c2ca9b04dfb0c869799e4d`.

For future releases, the maintainer must authenticate externally, confirm publishing rights under **`@zdeck`**, and deliberately choose a new version. Do not republish or modify the released 0.1.0 artifact, and do not put credentials in project files, chats or logs.

After authentication and scope verification, from `packages/plugin-sdk`:

```sh
npm test
npm pack --ignore-scripts --dry-run --json
npm publish --access public --ignore-scripts
```

The publish command is an intentional maintainer action for a future version, not part of tests or packaging. Verify the registry version and tarball integrity after every release. The Spotify source dependency is now pinned to the verified registry version 0.1.0. Publishing the SDK alone does not repair any existing installed plugin directory.

## Protocol v1 (Rust host handoff)

Transport: UTF-8 JSON objects, one per LF-terminated line on stdin/stdout, no banner or console logging on stdout. CRLF is accepted (CR is JSON whitespace). Invalid UTF-8, blank lines and non-object JSON are errors. Every request carries `protocolVersion: 1` and `id`: 1–64 ASCII letters, digits, `_` or `-`. Hosts must generate unique IDs for correlation; the SDK does **not** deduplicate requests or retain an ID cache. Reusing an ID can repeat an action.

Exactly these request shapes are allowed; unknown fields are rejected:

```json
{"protocolVersion":1,"id":"d1","type":"describe"}
{"protocolVersion":1,"id":"s1","type":"state"}
{"protocolVersion":1,"id":"c1","type":"configure","settings":{"url":"https://ha.example.test","token":"EXAMPLE-NOT-A-REAL-TOKEN"}}
{"protocolVersion":1,"id":"a1","type":"execute","action":"set-volume","args":{"volume":50}}
```

Success responses carry the same ID, version and `type: "result"`, with **either** `manifest` for describe **or** `state` for state/execute:

```json
{"protocolVersion":1,"id":"s1","type":"result","state":{"title":"Example","artist":"Artist","playback":"playing","volume":50}}
```

`execute` returns fresh observed state, not a bare acknowledgment. Spotify executes the command then reads state; readback failure is `outcome_unknown`. A successful result reports a completed command/readback, not a guarantee that another app/user cannot immediately change playback. Generic SDK state is a JSON object; individual plugins define its fields.

```json
{"protocolVersion":1,"id":"a1","type":"error","error":{"code":"invalid_arguments","message":"Action arguments do not match its configuration.","hint":"Use only declared fields within their integer bounds.","outcome":"not_started"}}
```

Malformed framing/JSON/IDs use `id: null` if a valid ID cannot be recovered; a valid ID survives other request-validation failures. `error.code`, `message`, `hint` and `outcome` are always present. Messages/hints are SDK-owned fixed strings; thrown strings, raw exception messages, process stderr and request data are not echoed. `outcome: "not_started"` means the execute handler was not entered; `"unknown"` means it was entered and a side effect **might** have happened, even for errors from a preflight check. Error code alone is not permission to retry.

### Bounds and lifecycle

- Requests: **16,384 bytes excluding LF**; CR, if used, counts. Oversize lines are discarded through LF with one `request_too_large` error, then framing recovers. A trailing nonempty line without LF is `invalid_request`; an oversized unterminated line is `request_too_large`. EOF with no pending bytes is clean.
- Responses: **65,536 bytes excluding LF**. Oversized serialized results become `response_too_large`. No events/background polling in v1. Handlers are trusted local code and must construct bounded JSON state; this serialization cap is not a memory sandbox for malicious plugin code.
- Manifest: **16,384 serialized UTF-8 bytes**, 1–32 actions, 0–8 config fields per action. Schema below is deliberately narrower than JSON Schema.
- Sequential processing: the host sends one request and awaits its response before sending another. The SDK processes pipelined lines sequentially and respects stdout backpressure, but hosts must not build unbounded queues. Bound host stdout/stderr reads, total logs and process lifetimes independently.
- Handler deadline: **10 seconds**. SDK supplies an `AbortSignal`, sends `timeout` and stops serving more requests. Abort is cooperative; a handler may still be alive or have changed external state. Host must reap/kill an unresponsive child (including one stuck in synchronous code or blocked output). Recommended host deadline: **12 seconds**, then terminate; do not assume the SDK timer can enforce OS isolation.
- EOF: finish complete received requests sequentially, reject a partial last line, then return. No shutdown message, cancellation message, streaming state or automatic restart/retry is implemented. Host closes stdin, waits a bounded grace period, then terminates a stuck process. Crash/pipe closure without a correlated result leaves an in-flight action uncertain.
- **Never automatically retry side-effecting actions**, including after timeout, crash, lost output or restart. Reconnect with describe and read state, then let the user decide. `next`, `previous` and `play-pause` are particularly unsafe to repeat.
- All logs belong on **stderr**, never stdout. Host must cap/drain stderr separately and avoid retaining track metadata or secrets in support logs. The reference entry point emits only a fixed transport-failure diagnostic. There is no automatic logging/retry loop.

### Manifest and configuration

```json
{
  "id":"spotify", "version":"0.1.0", "protocolVersion":1,
  "actions":[
    {"id":"play","title":"Play","config":{}},
    {"id":"set-volume","title":"Set volume","config":{"volume":{"type":"integer","minimum":0,"maximum":100}}}
  ]
}
```

Manifest/action/config IDs: `[a-z][a-z0-9-]{0,63}`; action IDs unique within the manifest. Versions: three dot-separated 1–4 digit numeric parts (no prerelease/build syntax yet). Titles: 1–80 UTF-16 code units, no ASCII control characters. Unknown manifest, action and config-schema fields are rejected. Integer bounds must be ordered safe JavaScript integers (±9,007,199,254,740,991). Every declared config field is required at execute time; extra fields, strings, fractional values, null and arrays are rejected. Empty configuration is exactly `{}`. Action configuration supports bounded integers and booleans only, not arbitrary strings, secrets, URLs or executable launch metadata. An integer may declare `control: {step: positiveInteger}` for slider/dial target values, or `choicesKey: identifier` for a selection list from state, never both. A boolean may declare `control: {stateKey: identifier}` for toggles; the state must contain a known boolean before toggling. At most one controlled field is allowed per action. These presentation fields do not authorize execution or replace plugin-side argument validation. Treat every manifest and request as untrusted at the host boundary too; an SDK validator cannot protect a host from a different implementation lying about its output. Do not store secrets in config or manifests.

## Spotify reference implementation

Supported: macOS Spotify desktop at `/Applications/Spotify.app`, already running, with a playable context. Actions: `play`, `pause`, `play-pause`, `next`, `previous`, `set-volume` (required integer `volume`, 0–100). Other actions take `{}`. The volume is **Spotify's player volume**, not system output volume. This is local desktop Automation, not Spotify Web API, OAuth, account/device selection, search, playlists or Linux MPRIS. No Web API developer access, client secret or account token is required; playback remains subject to the installed application's account/content restrictions. This slice makes no promise to bypass account restrictions or offer Web API parity.

The plugin uses `/usr/bin/osascript` directly (`shell: false`), fixed allowlisted **JavaScript for Automation (JXA)** scripts, and the `com.spotify.client` scripting dictionary. No arbitrary AppleScript/JXA source is interpolated: volume is validated before any process call and passed only as a numeric argv value, with an additional check in the fixed script. The installed `Spotify.sdef` was inspected for playback commands, current-track title/artist, player state and sound volume. The JXA binding itself has not been exercised against live Spotify in this slice.

Each invocation is capped at 3 seconds and 8,192 bytes for each captured output stream; timeout uses SIGKILL. A fixed running check occurs before state or commands, so the plugin does not intentionally launch Spotify. An installation/running check is not atomic: app closure mid-command can fail. State is read-only: `{ title, artist, playback, volume }`; title/artist are nullable strings capped at 2,048 UTF-16 code units each, playback is `playing | paused | stopped`, and volume is an integer 0–100. Stopped playback reports null title/artist. Track text is encoded with `JSON.stringify`, so quotes, tabs and newlines do not break JSONL.

### Error reference

Every code has a fixed actionable hint in the wire response:

| Code | Meaning / action |
| --- | --- |
| `invalid_request` | Fix version, exact fields, IDs, JSON, UTF-8 or framing. |
| `request_too_large` | Reduce the request below the byte cap. |
| `unknown_action` | Rediscover supported actions with describe. |
| `invalid_arguments` | Supply exactly the declared integer config within bounds. |
| `internal_error` | Unexpected plugin failure; inspect trusted local diagnostics, not raw errors over the wire. |
| `response_too_large` | Plugin author must return smaller state. |
| `timeout` | Operation deadline reached; restart if necessary and inspect state, no automatic retry. |
| `unsupported_platform` | Run Spotify plugin on macOS. |
| `app_missing` | Install readable Spotify desktop at `/Applications/Spotify.app`. |
| `app_not_running` | Open Spotify manually. |
| `automation_denied` | Allow the launching application to control Spotify in macOS Automation settings. |
| `command_failed` | Spotify/osascript failed, including unavailable osascript; verify installation/responsiveness. |
| `invalid_state` | Unexpected or oversized Spotify readback; check compatibility. |
| `outcome_unknown` | Command returned successfully but state readback failed; inspect state manually before retrying. |

### macOS permissions and troubleshooting

The first intentional state/action request may trigger macOS's Automation consent prompt for the responsible launcher (for example Terminal, or a future signed desktop host) to control Spotify. Approve only when you trust that launcher and plugin. If denied, open **System Settings → Privacy & Security → Automation**, find the actual launching application and enable Spotify. A terminal-based approval may not apply to a future desktop launcher. If no entry exists, deliberately run an operation from the intended trusted launcher to request consent; tests do not do this. Do not blanket-reset privacy permissions or grant Accessibility/Full Disk Access for this plugin. Locked-down/managed Macs may need administrator policy changes. Open Spotify yourself and establish a playable track/context before troubleshooting actions. On a readback error after a command, verify the UI or use a fresh state request before pressing again.

## Trust and remaining compatibility work

**Stdio is not a sandbox.** A Node or Python plugin runs arbitrary code with the current user's filesystem, network and OS permissions. Fixed scripts protect this reference's input boundary, not an untrusted package in general. Review source, origin, MIT license, runtime requirements and expected Spotify Automation access before intentionally running it. Only explicitly declared plugin settings are delivered after exact-package trust verification. This is not capabilities enforcement, signature verification or OS isolation; trusted plugins can still access user-level files, ambient environment and network. Never auto-execute a package on import/preview or accept a launch path from a phone/deck/remote manifest.

The Rust host in `crates/zdeck-plugin-host/src/plugin.rs` implements this language-neutral protocol without Node SDK internals and maintains independently bounded per-plugin sessions shared by native commands and the phone service. `plugin_install.rs` validates local folders, probes Node/Python and revalidates the complete manifest contract before describing a selected plugin. Plugin launches remove `NODE_OPTIONS` and `NODE_PATH`. The host serializes requests, bounds response framing, discards stderr, and kills/reaps failed processes. Any wire error stops only that plugin’s host instance, not healthy neighbors; recover through explicit enabling, never automatic action replay. Known Spotify setup errors use host-owned messages and hints; arbitrary plugin diagnostics are not reflected. Unknown-outcome warnings appear alongside setup hints. Terminating the direct plugin child does not guarantee termination of grandchildren: an already-started external command may still apply after a host timeout.

Automated verification covers Rust host/discovery, schema migration, TypeScript bridge/control validation, packed SDK consumption, self-contained Spotify packaging, and browser flows with fake IPC. Live Spotify/JXA, Automation attribution, the real folder opener, signed macOS distribution and real-phone plugin execution remain unverified. Python authoring is available in `packages/plugin-sdk-python` (not yet published to PyPI). Its standard-library tests and real-host integration run in the macOS/Windows/Linux CI matrix, including the Python 3.10 minimum. Local verification does not establish native parity across that matrix. Events, arbitrary service builders, protocol cancellation, bundled runtimes and cross-platform Spotify support remain deferred. The npm SDK **0.1.0 is published**; installed plugin folders still require a complete SDK runtime, not a symlink.
