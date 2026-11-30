import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { PluginError, serve, validateManifest } from '../../../packages/plugin-sdk/index.js';
import { createStockQuotes } from '../stock-quotes.js';

const TIME = 1_795_000_000_000;
const data = (symbol = 'AAPL', overrides = {}) => ({ chart: { error: null, result: [{ meta: {
  symbol, currency: 'USD', regularMarketPrice: 110, chartPreviousClose: 100, regularMarketTime: TIME / 1000, ...overrides,
} }] } });
const json = (body) => new Response(JSON.stringify(body));
const make = (options = {}) => createStockQuotes({ PluginError, now: () => TIME, fetch: async () => json(data()), ...options });

test('configure/describe are offline; settings are validated and a failed configure clears old settings', async () => {
  let calls = 0;
  const plugin = make({ fetch: async () => { calls++; return json(data()); } });
  validateManifest(plugin.manifest);
  plugin.configure({ tickers: '' });
  assert.equal(calls, 0);
  assert.equal((await plugin.state()).prices[0].label, 'AAPL');
  for (const tickers of ['AAPL,', 'AAPL,,MSFT', 'https://evil.test', '../AAPL', 'AAPL?x=1', 'AAPL\nMSFT', Array(11).fill('AAPL').join(',')]) {
    assert.throws(() => plugin.configure({ tickers }), { code: 'invalid_arguments' });
    await assert.rejects(plugin.state(), { code: 'invalid_arguments' });
  }
  assert.throws(() => plugin.configure({ tickers: 'AAPL', url: 'https://evil.test' }), { code: 'invalid_arguments' });
  assert.throws(() => plugin.configure({ tickers: [] }), { code: 'invalid_arguments' });
});

test('quotes use a fixed HTTPS origin, source timestamps, currency and prior-close change; cache avoids repeat requests', async () => {
  let clock = TIME;
  const calls = [];
  const plugin = make({ now: () => clock, fetch: async (url, init) => {
    calls.push({ url, init });
    return json(data(decodeURIComponent(new URL(url).pathname.split('/').at(-1))));
  } });
  plugin.configure({ tickers: ' aapl, MSFT, aapl, BRK-B, ^GSPC, 0700.HK ' });
  const first = await plugin.state();
  assert.deepEqual(first.prices.map((entry) => entry.label), ['AAPL', 'MSFT', 'BRK-B', '^GSPC', '0700.HK']);
  assert.deepEqual(first.prices[0].observation, { value: 110, unit: 'USD', observedAtMs: TIME });
  assert.equal(first.changes[0].observation.value, 10);
  assert.equal(first.changes[0].observation.unit, '%');
  assert.ok(calls.every(({ url, init }) => new URL(url).origin === 'https://query1.finance.yahoo.com' && init.redirect === 'error' && init.signal));
  first.prices[0].observation.value = 0;
  assert.equal((await plugin.execute('refresh', {})).prices[0].observation.value, 110);
  assert.equal(calls.length, 5);
  clock += 30_000;
  await plugin.state();
  assert.equal(calls.length, 10);
  assert.throws(() => plugin.execute('price', {}), { code: 'unknown_action' });
  assert.throws(() => plugin.execute('refresh', { ticker: 'AAPL' }), { code: 'invalid_arguments' });
});

test('saved numeric bindings survive settings reorder, removal, reconfigure and process restart', async () => {
  const plugin = make({ fetch: async (url) => json(data(new URL(url).pathname.split('/').at(-1))) });
  plugin.configure({ tickers: 'AAPL,MSFT' });
  const original = (await plugin.state()).prices;
  plugin.configure({ tickers: 'MSFT,AAPL' });
  const reordered = (await plugin.state()).prices;
  assert.equal(original[0].value, reordered[1].value);
  assert.equal(original[1].value, reordered[0].value);
  const restarted = make(); restarted.configure({ tickers: 'AAPL' });
  assert.equal((await restarted.state()).prices[0].value, original[0].value);
  plugin.configure({ tickers: 'MSFT' });
  assert.ok(!(await plugin.state()).prices.some((entry) => entry.value === original[0].value));
});

test('failures are per ticker, unavailable with no stale observation, and recovered only on a later deliberate refresh', async () => {
  let clock = TIME, fail = false, calls = 0;
  const plugin = make({ now: () => clock, fetch: async (url) => {
    calls++;
    if (url.includes('/MSFT?')) return new Response('{}', { status: 404 });
    if (fail) return new Response('private upstream text', { status: 429 });
    return json(data());
  } });
  plugin.configure({ tickers: 'AAPL,MSFT' });
  assert.equal((await plugin.state()).prices[0].available, true);
  fail = true; clock += 30_000;
  const failed = await plugin.state();
  assert.equal(failed.prices[0].available, false);
  assert.match(failed.prices[0].description, /Rate limited/);
  assert.match(failed.prices[1].description, /Ticker not found/);
  assert.equal(failed.prices[0].observation, undefined);
  assert.ok(!JSON.stringify(failed).includes('private upstream text'));
  fail = false;
  await plugin.state(); assert.equal(calls, 4);
  clock += 30_000;
  assert.equal((await plugin.state()).prices[0].available, true);
});

test('malformed, mismatched, oversized, future and nonnumeric data never become usable quotes', async () => {
  const invalid = [null, {}, data('MSFT'), data('AAPL', { regularMarketPrice: '110' }),
    data('AAPL', { regularMarketPrice: -1 }), data('AAPL', { regularMarketPrice: 1e20 }),
    data('AAPL', { regularMarketTime: String(TIME / 1000) }), data('AAPL', { regularMarketTime: TIME / 1000 + 301 }),
    data('AAPL', { currency: '<USD>' })];
  for (const body of invalid) {
    const plugin = make({ fetch: async () => json(body) }); plugin.configure({ tickers: 'AAPL' });
    assert.equal((await plugin.state()).prices[0].available, false);
  }
  for (const fetch of [async () => new Response('not JSON'), async () => new Response('x'.repeat(256 * 1024 + 1)),
    async () => { throw new Error('private exception'); }]) {
    const plugin = make({ fetch }); plugin.configure({ tickers: 'AAPL' });
    assert.equal((await plugin.state()).prices[0].available, false);
  }
});

test('missing previous close only disables change; old quote timestamps stay old rather than pretending to be live', async () => {
  const plugin = make({ fetch: async () => json(data('AAPL', { chartPreviousClose: null, regularMarketTime: TIME / 1000 - 86400 })) });
  plugin.configure({ tickers: 'AAPL' });
  const state = await plugin.state();
  assert.equal(state.prices[0].available, true);
  assert.equal(state.prices[0].observation.observedAtMs, TIME - 86400_000);
  assert.equal(state.changes[0].available, false);
  assert.equal(state.changes[0].observation, undefined);
});

test('aborted fetch yields unavailable, no retries', async () => {
  let calls = 0;
  const plugin = make({ fetch: async (_url, { signal }) => { calls++; signal.throwIfAborted(); } });
  plugin.configure({ tickers: 'AAPL' });
  const controller = new AbortController(); controller.abort();
  const state = await plugin.state({ signal: controller.signal });
  assert.equal(state.prices[0].available, false);
  assert.match(state.prices[0].description, /timed out/);
  assert.equal(calls, 1);
});

test('stdio round trip configures without fetching, reads values, and refuses execution of a value binding', async () => {
  let output = '', calls = 0;
  const plugin = make({ fetch: async () => { calls++; return json(data()); } });
  const requests = [
    { type: 'describe' }, { type: 'configure', settings: { tickers: 'AAPL' } },
    { type: 'state' }, { type: 'execute', action: 'price', args: { stock: 1 } },
    { type: 'execute', action: 'refresh', args: {} },
  ].map((fields, i) => JSON.stringify({ protocolVersion: 1, id: `r${i}`, ...fields }) + '\n');
  await serve(plugin, { input: Readable.from(requests), output: new Writable({ write(chunk, _encoding, done) { output += chunk; done(); } }) });
  const frames = output.trim().split('\n').map(JSON.parse);
  assert.deepEqual(frames[0].manifest, plugin.manifest);
  assert.deepEqual(frames[1].state, {});
  assert.equal(frames[2].state.prices[0].observation.value, 110);
  assert.equal(frames[3].error.code, 'unknown_action');
  assert.equal(frames[4].state.prices[0].observation.value, 110);
  assert.equal(calls, 1);
});
