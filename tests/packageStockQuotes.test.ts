import { expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parsePluginSnapshot, pluginChoices, pluginValue } from '../src/lib/plugin';
const { packageStockQuotes } = await import(new URL('../scripts/package-spotify.mjs', import.meta.url).href) as {
  packageStockQuotes(output: string): Promise<string>;
};

it('runs a self-contained Stock Quotes package through the public SDK and existing app value/selection contract', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'zdeck-stocks-')));
  try {
    const folder = await packageStockQuotes(join(root, 'stock-quotes'));
    const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
    const metadata = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    expect(metadata.scripts).toBeUndefined();
    expect(JSON.stringify(metadata)).not.toContain('file:');
    const described = spawnSync(process.execPath, ['main.js'], { cwd: folder, encoding: 'utf8', timeout: 5000,
      input: '{"protocolVersion":1,"id":"d","type":"describe"}\n{"protocolVersion":1,"id":"c","type":"configure","settings":{"tickers":"AAPL"}}\n' });
    expect(described.status, described.stderr).toBe(0);
    const frames = described.stdout.trim().split('\n').map((line) => JSON.parse(line));
    expect(frames[0].manifest).toEqual(manifest);
    expect(frames[1].state).toEqual({});
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { serve, PluginError } from '@zdeck/plugin-sdk';
      import { createStockQuotes } from './stock-quotes.js';
      await serve(createStockQuotes({ PluginError, fetch: async () => new Response(JSON.stringify({ chart: { result: [{ meta: {
        symbol: 'AAPL', currency: 'USD', regularMarketPrice: 123.45, chartPreviousClose: 120, regularMarketTime: 1700000000
      }}], error: null } })) }));
    `], { cwd: folder, encoding: 'utf8', timeout: 5000,
      input: '{"protocolVersion":1,"id":"c","type":"configure","settings":{"tickers":"AAPL"}}\n{"protocolVersion":1,"id":"s","type":"state"}\n' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe('');
    const state = JSON.parse(run.stdout.trim().split('\n')[1]).state;
    const snapshot = parsePluginSnapshot({ status: 'connected', manifest, state, lastError: null });
    expect(snapshot).not.toBeNull();
    for (const value of snapshot!.manifest!.values!) {
      const choices = pluginChoices(snapshot!, value.config.stock);
      expect(choices).toHaveLength(1);
      const observation = pluginValue(snapshot!, { id: 'quote', action: 'plugin', label: 'AAPL', pluginId: 'stock-quotes',
        pluginAction: value.id, pluginArgs: { stock: choices![0].value }, presentation: 'value' });
      expect(observation?.observedAtMs).toBe(1700000000000);
      expect(observation?.value).toBeTypeOf('number');
      expect(observation?.unit).toBe(value.id === 'price' ? 'USD' : '%');
    }
    await packageStockQuotes(folder);
  } finally { await rm(root, { recursive: true, force: true }); }
});
