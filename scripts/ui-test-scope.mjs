import { fileURLToPath } from 'node:url';

export const uiTestDir = 'tests/ui';
const galleryFiles = new Set([
  `${uiTestDir}/gallery.spec.ts`,
  `${uiTestDir}/design-system-primitives.spec.ts`,
]);
const specSuffix = '.spec.ts';

export function classifyUiSpec(repoPath) {
  if (!repoPath.startsWith(uiTestDir + '/') || !repoPath.endsWith(specSuffix)) return null;
  return galleryFiles.has(repoPath) ? 'gallery' : 'app';
}

export function uiTestScope(scope = 'all', ci = false) {
  if (!['all', 'gallery', 'app'].includes(scope)) throw new Error(`Unknown UI test scope: ${scope}`);
  if (ci && scope !== 'all') throw new Error('CI requires the complete UI scope');
  return scope;
}

export function uiTestPatterns(scope) {
  const gallery = [...galleryFiles].map(file => {
    const absolute = fileURLToPath(new URL('../' + file, import.meta.url)).replaceAll('\\', '/');
    // Playwright tests absolute paths, with a forward-slash fallback on Windows.
    return new RegExp('^' + absolute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  });
  return {
    testMatch: scope === 'gallery' ? gallery : '**/*' + specSuffix,
    ...(scope === 'app' ? { testIgnore: gallery } : {}),
  };
}
