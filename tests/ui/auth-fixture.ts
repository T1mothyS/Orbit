import { expect, request, type APIRequestContext, type BrowserContext } from '@playwright/test';

const origin = 'http://127.0.0.1:4187';
const sharedAccounts = ['preview', 'preview-guards', 'preview-settings', 'preview-context', 'preview-notifications',
  'preview-chat-experience', 'preview-checkin', 'preview-checkin-actions', 'preview-schedule-recovery',
  'preview-settings-library'];
const tokens = new Map<string, Promise<string>>();

export type IsolatedConnection = { Connection: 'close' };

async function login(client: APIRequestContext, email: string, base = origin, connection?: IsolatedConnection): Promise<string> {
  const response = await client.post(base + '/api/auth/login', {
    headers: connection,
    data: { email, password: 'OrbitPreview123!' },
  });
  expect(response.status(), `Synthetic fixture login for ${email}`).toBe(200);
  return (await response.json()).token as string;
}

/** Share real sessions across workers and retries only for stable synthetic accounts. */
export default async function seedSharedSessions() {
  const client = await request.newContext();
  try {
    const sessions: Record<string, string> = {};
    for (const name of sharedAccounts) {
      const email = name + '@example.invalid';
      sessions[email] = await login(client, email);
    }
    process.env.ORBIT_UI_SHARED_SESSIONS = JSON.stringify(sessions);
  } finally {
    await client.dispose();
  }
}

export async function fixtureToken(context: BrowserContext, email: string, base = origin, connection?: IsolatedConnection): Promise<string> {
  const shared = base === origin ? JSON.parse(process.env.ORBIT_UI_SHARED_SESSIONS || '{}') as Record<string, string> : {};
  const key = base + '/' + email;
  // Ephemeral previews can reuse a port but never a session from a previous database.
  if (base === origin && !tokens.has(key)) {
    tokens.set(key, shared[email] ? Promise.resolve(shared[email]) : login(context.request, email, base, connection));
  }
  const token = await (base === origin ? tokens.get(key)! : login(context.request, email, base, connection));
  // Each test gets its own protected-page cookie through the real authenticated API.
  const me = await context.request.get(base + '/api/auth/me', { headers: { ...connection, Authorization: `Bearer ${token}` } });
  expect(me.status()).toBe(200);
  return token;
}
