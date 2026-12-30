import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readWeatherLocations,
  createCalendarAlertReader,
  saveAndReloadNotificationPreferences,
  loadNotificationPreferences,
  saveNotificationPreferences,
} from '../src/services/notification-preferences.js';

test('选择常驻地点会立即提交完整地点数据', async () => {
  const homeLocation = {
    name: '深圳',
    admin1: '广东',
    country: '中国',
    latitude: 22.5431,
    longitude: 114.0579,
    timezone: 'Asia/Shanghai',
  };
  let capturedInput = '';
  let capturedInit: RequestInit | undefined;

  await saveNotificationPreferences(
    { enabled: true, homeLocation },
    { Authorization: 'Bearer test-token' },
    async (input, init) => {
      capturedInput = input;
      capturedInit = init;
      return new Response(JSON.stringify({ preference: { homeLocation } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  );

  assert.equal(capturedInput, '/api/notification-preferences');
  assert.equal(capturedInit?.method, 'PUT');
  assert.equal((capturedInit?.headers as Record<string, string>).Authorization, 'Bearer test-token');
  assert.deepEqual(JSON.parse(String(capturedInit?.body)).homeLocation, homeLocation);
});

test('通知设置接口失败时不会被当作保存成功', async () => {
  await assert.rejects(
    saveNotificationPreferences(
      { homeLocation: null },
      {},
      async () => new Response(JSON.stringify({ error: '地点保存失败' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
    /地点保存失败/,
  );
});

test('保存通知设置后会重新读取服务端持久化值', async () => {
  const calls: string[] = [];
  const persisted = {
    enabled: true,
    hour: 19,
    minute: 0,
    reminderEmail: 'saved@example.com',
  };
  const result = await saveAndReloadNotificationPreferences(
    { enabled: true, hour: 19, minute: 0, reminderEmail: 'saved@example.com' },
    { Authorization: 'Bearer test-token' },
    async (input, init) => {
      calls.push(`${init.method} ${input}`);
      return init.method === 'PUT'
        ? new Response(JSON.stringify({ success: true, preference: persisted }), { status: 200 })
        : new Response(JSON.stringify({ preference: persisted }), { status: 200 });
    },
  );

  assert.deepEqual(calls, ['PUT /api/notification-preferences', 'GET /api/notification-preferences']);
  assert.deepEqual(result.preference, persisted);
});

const city = { name: '石家庄市', latitude: 38.04, longitude: 114.5, timezone: 'Asia/Shanghai', country: '中国', admin1: '河北省' };

test('weather search returns only the six values that notification readback can confirm', async () => {
  let calls = 0;
  const result = await readWeatherLocations(async (url, init) => {
    assert.equal(url, '/api/weather/locations?q=' + encodeURIComponent('石家庄 & 河北'));
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    calls++;
    return Response.json({ locations: [{ ...city, id: 17, admin2: '合成市辖区', displayName: '合成名', countryCode: 'CN' },
      { ...city, name: '  地点  ', country: '', admin1: undefined }] });
  }, '石家庄 & 河北', new AbortController().signal);
  assert.equal(calls, 1);
  assert.deepEqual(result, [city, { ...city, name: '地点', country: null, admin1: null }]);
});

test('a partial or malformed location response cannot masquerade as an empty or selectable list', async () => {
  const read = (data: unknown, status = 200) => readWeatherLocations(async () => Response.json(data, { status }),
    '合成地点', new AbortController().signal);
  assert.deepEqual(await read({ locations: [] }), []);
  for (const body of [{}, { locations: null }, { locations: {} }, { locations: [city], success: false },
    { locations: [city], error: '未读取' }]) await assert.rejects(read(body), /地点/);
  for (const status of [202, 206]) await assert.rejects(read({ locations: [city] }, status), /地点/);
  for (const invalid of [{ name: '' }, { name: 'x'.repeat(101) }, { admin1: 8 }, { country: [] }, { timezone: '???' },
    { timezone: undefined }, { latitude: null }, { latitude: '1' }, { latitude: -91 }, { longitude: 181 }]) {
    await assert.rejects(read({ locations: [city, { ...city, ...invalid }] }), /地点/);
  }
  const control = new AbortController();
  await assert.rejects(readWeatherLocations(async () => {
    control.abort();
    return Response.json({ locations: [city] });
  }, '合成地点', control.signal), { name: 'AbortError' });
});

test('notification preferences require final synchronous replies even when all the fields are present', async () => {
  for (const status of [202, 206]) {
    const preference = { enabled: true, minute: 0, timezone: 'Pacific/Honolulu' };
    await assert.rejects(loadNotificationPreferences({}, async () => Response.json({ preference }, { status })), { status });
    await assert.rejects(saveNotificationPreferences({ enabled: true }, {}, async () =>
      Response.json({ success: true, preference }, { status })), { status });
  }
});

test('a calendar preference needs a switch or an established legacy view, without relaxing Settings', async () => {
  const now = { browserEnabled: true, timezone: 'Asia/Shanghai' };
  const read = (preference: unknown, status = 200, outcome: object = {}) =>
    createCalendarAlertReader(async (input, init) => {
      assert.equal(input, '/api/notification-preferences');
      assert.equal(init.method, 'GET');
      assert.ok(init.signal);
      return Response.json({ preference, ...outcome }, { status });
    })(new AbortController().signal);
  assert.deepEqual(await read(now), { timezone: now.timezone });
  assert.deepEqual(await read({ enabled: false, hour: 8 }), { timezone: undefined });
  assert.deepEqual(await read({ browserEnabled: true }), { timezone: undefined });
  await assert.rejects(loadNotificationPreferences({}, async () => Response.json({ preference: { browserEnabled: true } })));
  for (const invalid of [null, [], {}, { enabled: true }, { unrelated: true }, { browserEnabled: false },
    { ...now, timezone: 'Not/A_City' }, { ...now, timezone: null }, { ...now, browserEnabled: 'false' }]) {
    assert.equal(await read(invalid), null);
  }
  assert.equal(await read(now, 202), null);
  assert.equal(await read(now, 206), null);
  assert.equal(await read(now, 200, { success: false }), null);
  assert.equal(await read(now, 200, { error: '未能核对' }), null);
});

test('calendar channel preferences do not outlive a superseded request', async () => {
  const controller = new AbortController();
  const read = createCalendarAlertReader(async () => {
    controller.abort();
    return Response.json({ preference: { browserEnabled: true } });
  });
  await assert.rejects(read(controller.signal), { name: 'AbortError' });
});

test('calendar channel availability survives refreshes but is local to one reader', async () => {
  const legacy = { enabled: false, hour: 8 };
  const full = { ...legacy, browserEnabled: false };
  let preference: typeof legacy | typeof full = full;
  const fetcher = async () => Response.json({ preference });
  const read = createCalendarAlertReader(fetcher);
  const signal = new AbortController().signal;
  assert.equal(await read(signal), null);
  preference = legacy;
  assert.equal(await read(signal), null);
  assert.deepEqual(await createCalendarAlertReader(fetcher)(signal), { timezone: undefined });
  preference = { ...full, browserEnabled: true };
  assert.deepEqual(await read(signal), { timezone: undefined });
  preference = legacy;
  assert.equal(await read(signal), null);
});
