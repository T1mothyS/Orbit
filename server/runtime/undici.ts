import { createRequire } from 'node:module';
import { OptionalModuleError } from './optional-module.js';

const localRequire = createRequire(import.meta.url);
type Transport = typeof import('undici');

// This locked package is CommonJS. Keep the caller's last authorization check
// and transport handoff in one turn. Node caches successful local loads.
export function loadUndici<K extends 'Agent' | 'ProxyAgent' | 'request'>(key: K): Transport[K] {
  try {
    const value = (localRequire('undici') as Transport)[key];
    if (typeof value === 'function') return value;
  } catch {
    // Loader failures can contain package paths and configuration.
  }
  throw new OptionalModuleError('HTTP 传输组件', 'load');
}
