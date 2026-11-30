import { PluginError, serve } from '@zdeck/plugin-sdk';
import { createStockQuotes } from './stock-quotes.js';

try {
  await serve(createStockQuotes({ PluginError }));
} catch {
  console.error('Stock Quotes plugin transport failed. Check the local host connection.');
  process.exitCode = 1;
}
