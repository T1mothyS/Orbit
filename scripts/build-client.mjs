import { pathToFileURL } from 'node:url';
import { writeProductHelp } from './build-product-help.mjs';

// npm forwards arguments to the final command in a script. Keep the Vite
// option and the subsequent help generation in the same invocation.
export function clientBuildOptions(args) {
  if (args.length === 0) return {};
  if (args.length === 1 && args[0] === '--manifest') return { build: { manifest: true } };
  throw new Error('Usage: npm run build:client [-- --manifest]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = clientBuildOptions(process.argv.slice(2));
  const { build } = await import('vite');
  await build(options);
  writeProductHelp();
}
