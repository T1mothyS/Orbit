import { expect, type Locator } from '@playwright/test';

export async function checkAlert(alert: Locator, label: string) {
  await expect(alert).toBeVisible();
  const result = await alert.evaluate(node => {
    const { color, backgroundColor } = getComputedStyle(node);
    const luminance = (value: string) => value.match(/\d+/g)!.slice(0, 3).map(channel => {
      const x = Number(channel) / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
    const a = luminance(color), b = luminance(backgroundColor);
    return { color, backgroundColor, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  });
  expect(result.backgroundColor).toMatch(/^rgb\(/);
  expect(result.ratio).toBeGreaterThanOrEqual(4.5);
  console.log(label + ' alert contrast', JSON.stringify(result));
}
