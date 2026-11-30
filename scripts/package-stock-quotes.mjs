// Offline packaging only: no dependency install, plugin launch, or user settings changes.
import { packageStockQuotes } from './package-spotify.mjs';
try {
  if (process.argv.length !== 2) throw new Error('This command takes no output argument.');
  console.log(`Packaged Stock Quotes folder: ${await packageStockQuotes()}`);
  console.log('Copy the complete stock-quotes folder into your zDeck plugin folder, then Refresh in desktop Settings. Nothing was installed or enabled.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Stock Quotes packaging failed.');
  process.exitCode = 1;
}
