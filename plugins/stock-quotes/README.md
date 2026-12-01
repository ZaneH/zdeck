# Stock Quotes for zDeck

An **external**, MIT-licensed process plugin, not a built-in stock integration.
Display a stock's regular-session price and daily percentage change without an API
key, Yahoo account, Python, npm install or paid data subscription setup.
Requires Node.js **22.18.0+** and the matching zDeck app/SDK with read-only plugin
values and settings support. The released npm SDK 0.1.0 alone is insufficient;
the offline package bundles the repository SDK.

## Setup

1. Install a reviewed complete `stock-quotes` folder or local `.zdx` through
   **Settings → Integrations → External plugins → Install from… → Local .zdx**.
   Install disabled, then explicitly trust the package. A plugin is **not sandboxed**;
   it runs with your user-level permissions.
2. In **Connection settings → Load settings**, enter comma-separated Yahoo Finance
   tickers, e.g. `AAPL, MSFT, NVDA`. Up to ten entries; blank uses `AAPL`. Apply
   settings, enable the plugin, then choose **Read state**. No network request is
   made by describe, configuration, installation or enablement.
3. Use **Add control → Plugins → Stock price (may be delayed)** or
   **Stock daily change (%)**, then select the ticker in the Inspector's stock
   dropdown. Give the tile a useful label, such as `AAPL`. Price includes the
   provider's currency (not converted to your local currency).
4. Use the tile's **Refresh** to deliberately read quotes. You can also add a
   **Refresh stock quotes** button; it refreshes all configured tickers. Requests
   within 30 seconds reuse the last result, including unavailable results.
   There is **no background polling** or automatic retry.

Symbols use Yahoo Finance notation: `BRK-B`, `0700.HK`, `VOD.L`. Case and outer
spaces are normalized; duplicate symbols are removed. Use commas, not semicolons
or URLs. There is no downloaded symbol catalogue or remote autocomplete in this
version. Disable before changing settings; Apply saves through zDeck's existing
OS credential-store-backed plugin settings. Settings failures stay visible; there
is no plaintext fallback. Tickers are separate from deck exports; a recipient
must configure matching tickers. Numeric bindings are stable hashes of the
provider and ticker, so reordering settings or restarting never retargets a tile.
Removing a ticker makes its saved tile unavailable rather than choosing another.

## Data and limitations

Quotes use Yahoo Finance's **unofficial public chart endpoint** over HTTPS. No
credentials are sent. Configured symbols are sent to Yahoo when you deliberately
refresh; network access is limited by this implementation to
`https://query1.finance.yahoo.com/v8/finance/chart/<symbol>?interval=1d&range=1d`.
Redirects are refused, responses are capped at 256 KiB each, and up to ten parallel
requests share a seven-second deadline. Requests and upstream errors are not
logged. This fixed endpoint is not an OS sandbox or a promise about malicious
plugins generally.

- **Not a real-time trading feed.** Display titles explicitly warn about delay.
  A tile's timestamp comes from the provider's regular-market quote time, **not**
  the refresh time. Old/closed-market quotes retain their old timestamps; after-hours
  and pre-market prices are not displayed. Refresh does not make an old quote fresh.
- Daily change is `(regularMarketPrice − chartPreviousClose) / chartPreviousClose × 100`.
  A missing/invalid prior close disables change without hiding an otherwise valid price.
  This is not total return, adjusted portfolio P&L, or a currency conversion.
- A bad ticker, rate limit, timeout, missing currency or malformed response makes
  that symbol unavailable, without stopping other symbols or retaining an old
  successful observation as current. Correct the ticker/settings or wait and
  deliberately refresh. No raw provider error is shown.
- Yahoo can change/block/rate-limit this endpoint without notice or a service
  guarantee. The plugin's MIT licence covers its code, **not market-data rights**.
  Review [Yahoo's terms](https://legal.yahoo.com/us/en/yahoo/terms/otos/index.html)
  and applicable exchange terms before use or redistribution. This implementation
  makes no representation that Yahoo authorizes this API or commercial redistribution.
  Not affiliated with Yahoo; not investment advice.

## Build and verification

From the zDeck repository root:

```sh
npm run plugin:test:stock-quotes
npm run build
npm run plugin:zdx:stock-quotes
```

Output: `dist/plugins/stock-quotes.zdx` and the complete
`dist/plugins/stock-quotes/` folder. Package **after** a frontend build, which can
clear `dist`. Recipients do not run npm or install dependencies. Packaging does
not install, trust, enable, sign or publish anything.

The registry entry is **in development**, not install-enabled. A maintainer must
publish an immutable source commit/archive, supply an authorized external signing
key, verify the signed record, and complete native release QA before exposing a
registry Install link. No key is generated or searched for here.

Implementation uses only portable Node APIs on Windows, macOS and Linux. Automated
fake-response tests cover parsing, bounds, failures, caching, stable restart
bindings and stdio. They run in the three-OS CI matrix; adding the job is **not**
evidence it has passed there. Local live AAPL/MSFT reads through the packaged plugin and isolated unsigned
`.zdx` validation/disabled installation through the Rust host passed during
development; signed installation, native settings persistence and actual
Windows/macOS/Linux webview/phone rendering remain release verification gaps.
