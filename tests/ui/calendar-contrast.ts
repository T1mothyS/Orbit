import type { Locator } from '@playwright/test';

// Composite solid calendar surfaces with the browser's own CSS colour parser.
// Opacity applies to an entire layer, including its descendants.
export function calendarContrast(root: Locator, selectors: string[], inkStyle: 'color' | 'borderTopColor' = 'color') {
  return root.evaluate((panel, { targets, inkStyle }) => {
    function sample(start: Element, text: boolean) {
      let child: HTMLCanvasElement | undefined;
      let alpha = 1;
      for (let node: Element | null = start; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage !== 'none' || style.filter !== 'none' || style.mixBlendMode !== 'normal') {
          throw Error('Expected solid calendar layers on ' + node.className);
        }
        const layer = document.createElement('canvas');
        layer.width = layer.height = 1;
        const brush = layer.getContext('2d')!;
        brush.fillStyle = style.backgroundColor;
        brush.fillRect(0, 0, 1, 1);
        if (child) {
          brush.globalAlpha = alpha;
          brush.drawImage(child, 0, 0);
        } else if (text) {
          brush.fillStyle = style[inkStyle];
          brush.fillRect(0, 0, 1, 1);
        }
        child = layer;
        alpha = Number(style.opacity);
        const pixel = brush.getImageData(0, 0, 1, 1).data;
        if (pixel[3] === 255 && alpha === 1 && node.contains(panel.parentElement)) {
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const outer = getComputedStyle(parent);
            if (outer.opacity !== '1' || outer.filter !== 'none' || outer.mixBlendMode !== 'normal') {
              throw Error('Translucent calendar ancestor ' + parent.className);
            }
          }
          return Array.from(pixel).slice(0, 3);
        }
      }
      throw Error('Missing opaque calendar surface');
    }
    function luminance(rgb: number[]) {
      return rgb.map(channel => {
        const x = channel / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
    }
    return targets.map(selector => {
      const node = panel.querySelector(selector);
      if (!node || !node.getClientRects().length) throw Error('Missing calendar text ' + selector);
      const ink = sample(node, true), surface = sample(node, false);
      const a = luminance(ink), b = luminance(surface);
      return { selector, ink, surface, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    });
  }, { targets: selectors, inkStyle });
}
