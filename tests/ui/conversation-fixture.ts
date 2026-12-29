import type { Page, BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

export const base = 'http://127.0.0.1:4187';
export const endpoint = base + '/api/orbit/conversations';
export const main = { id: 'primary', title: 'Orbit', is_main: 1 };
export const other = { id: 'album', title: '相册计划', is_main: 0 };
export const list = { conversations: [main, other] };
export const input = (page: Page) => page.getByRole('textbox', { name: 'AI 助手输入框' });

export async function prepare(page: Page, context: BrowserContext, width: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.setViewportSize({ width, height: width < 768 ? 620 : 900 });
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/orbit/') && request.method() !== 'GET') writes.push(request.method() + ' ' + path);
  });
  await page.route(base + '/api/orbit/requests', route => route.abort());
  await page.route(base + '/api/orbit/requests?*', route => route.fulfill({ json: { requests: [] } }));
  await page.route(endpoint + '/*/attachments', route => route.fulfill({ json: { attachments: [] } }));
  await page.route(base + '/api/ai-schedule/history?*', route =>
    route.fulfill({ json: { messages: [{ id: 'm1', role: 'assistant', text: '聊天内容可读' }] } }));
  return { errors, writes };
}

export async function readyComposer(page: Page) {
  // The fixture intercepts every submission. An unconfigured model must
  // not make an unintended dispatch look like a successful guard.
  await page.route(base + '/api/orbit/ai-connections', route => route.fulfill({ json: { connections: [{
    id: 'workbuddy', providerType: 'workbuddy', name: 'WorkBuddy', baseUrl: '', builtin: true,
    enabled: true, connected: true, configuredModels: [], defaultModel: '', modelCount: 1,
  }] } }));
  await page.route(base + '/api/models', route => route.fulfill({ json: { models: [{ id: 'one', name: '合成模型' }] } }));
  await page.route(base + '/api/orbit/ai-routing', route => route.fulfill({ json: {
    default: { connectionId: 'workbuddy', modelId: 'one' }, overrides: {}, configured: true, revision: 'before',
  } }));
}
