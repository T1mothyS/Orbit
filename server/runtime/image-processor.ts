import { optionalModule } from './optional-module.js';

// Cache the factory only. Every image keeps its own byte, pixel and format checks.
export const loadImageProcessor = optionalModule('图片处理服务', async () => {
  const { default: sharp } = await import('sharp');
  if (typeof sharp !== 'function') throw new Error('Missing image processor');
  return sharp;
});
