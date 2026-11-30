import { createHash } from 'node:crypto';
import manifest from './manifest.json' with { type: 'json' };

const MAX_BODY_BYTES = 256 * 1024;
const CACHE_MS = 30_000;
const TICKER = /^[A-Z0-9^][A-Z0-9.^=-]{0,31}$/;
const safeNumber = (value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
const binding = (ticker) => createHash('sha256').update(`yahoo-finance\n${ticker}`).digest().readUIntBE(0, 6);

// Bound streamed bodies too: Content-Length is optional and cannot be trusted.
async function readJson(response) {
  if (!response.body) throw new Error('Missing body');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error('Oversized body');
      }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { reader.releaseLock(); }
}

export function createStockQuotes({ fetch: doFetch = globalThis.fetch, PluginError, now = Date.now } = {}) {
  if (typeof doFetch !== 'function' || typeof PluginError !== 'function') throw new TypeError('Stock Quotes needs fetch and PluginError.');
  let tickers = null;
  let cached = null;
  let cachedAt = 0;

  function configure(settings) {
    tickers = null;
    cached = null;
    if (!settings || Object.keys(settings).length !== 1 || typeof settings.tickers !== 'string'
      || Buffer.byteLength(settings.tickers) > 2048) throw new PluginError('invalid_arguments');
    const list = (settings.tickers.trim() || 'AAPL').split(',').map((ticker) => ticker.trim().toUpperCase());
    if (list.length > 10 || list.some((ticker) => !TICKER.test(ticker))) throw new PluginError('invalid_arguments');
    const unique = [...new Set(list)];
    const ids = unique.map(binding);
    if (ids.some((id) => id < 1) || new Set(ids).size !== ids.length) throw new PluginError('invalid_arguments');
    tickers = unique;
  }

  async function quote(ticker, signal) {
    const base = { value: binding(ticker), label: ticker, available: false };
    const unavailable = (description) => ({ price: { ...base, description }, change: { ...base, description } });
    try {
      // shortcut: Yahoo's no-key chart API is unofficial; replace if access or terms change.
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=1d`;
      const response = await doFetch(url, { signal, redirect: 'error', headers: { 'User-Agent': 'zDeck Stock Quotes/0.1.0', Accept: 'application/json' } });
      if (!response.ok) return unavailable(response.status === 429 ? 'Rate limited — wait before refreshing.'
        : response.status === 404 ? 'Ticker not found — check its Yahoo Finance symbol.' : 'Quote service unavailable — try later.');
      const data = await readJson(response);
      const meta = data?.chart?.result?.[0]?.meta;
      const at = meta?.regularMarketTime * 1000;
      if (data?.chart?.error || meta?.symbol !== ticker || !safeNumber(meta.regularMarketPrice) || meta.regularMarketPrice < 0
        || !Number.isSafeInteger(meta.regularMarketTime) || !Number.isSafeInteger(at) || at <= 0 || at > now() + 300_000
        || typeof meta.currency !== 'string' || !/^[A-Za-z]{3,6}$/.test(meta.currency)) {
        return unavailable('Quote data unavailable — check the ticker or try later.');
      }
      const description = 'Yahoo Finance · Regular session · May be delayed; timestamp is the market quote time.';
      const price = { ...base, available: true, description,
        observation: { value: meta.regularMarketPrice, unit: meta.currency, observedAtMs: at } };
      const previous = meta.chartPreviousClose;
      const change = safeNumber(previous) && previous > 0 ? (meta.regularMarketPrice - previous) / previous * 100 : null;
      return { price, change: safeNumber(change) ? { ...base, available: true, description,
        observation: { value: change, unit: '%', observedAtMs: at } }
        : { ...base, description: 'Previous close unavailable — daily change cannot be calculated.' } };
    } catch {
      return unavailable(signal.aborted ? 'Quote request timed out — try later.' : 'Quote unavailable — check the network or ticker, then try later.');
    }
  }

  async function state({ signal } = {}) {
    if (!tickers) throw new PluginError('invalid_arguments');
    if (cached && now() - cachedAt >= 0 && now() - cachedAt < CACHE_MS) return structuredClone(cached);
    const bounded = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(7000)]);
    const quotes = await Promise.all(tickers.map((ticker) => quote(ticker, bounded)));
    cached = { prices: quotes.map((item) => item.price), changes: quotes.map((item) => item.change) };
    cachedAt = now();
    return structuredClone(cached);
  }

  return { manifest, configure, state, execute(action, args, context) {
    if (action !== 'refresh') throw new PluginError('unknown_action');
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) throw new PluginError('invalid_arguments');
    return state(context);
  } };
}
