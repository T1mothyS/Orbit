import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

import {
  clearWeatherCaches,
  extractWeatherLocationQuery,
  getDailyWeather,
  isWeatherQuestion,
  searchLocations,
} from './weather-service.js';

test('天气意图优先使用问题中的明确地点', () => {
  assert.equal(isWeatherQuestion('北京明天天气怎么样？'), true);
  assert.equal(extractWeatherLocationQuery('北京明天天气怎么样？'), '北京');
  assert.equal(extractWeatherLocationQuery('今天天气怎么样？'), null);
  assert.equal(isWeatherQuestion('帮我安排明天下午的会议'), false);
});
test('地点搜索标准化结果并在缓存期内复用', async () => {
  clearWeatherCaches();
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    return new Response(JSON.stringify({
      results: [{
        id: 1,
        name: '朝阳区',
        admin1: '北京市',
        country: '中国',
        country_code: 'CN',
        latitude: 39.92,
        longitude: 116.44,
        timezone: 'Asia/Shanghai',
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const first = await searchLocations('朝阳区', { fetcher, now: 1_000 });
  const second = await searchLocations('朝阳区', { fetcher, now: 2_000 });
  assert.equal(calls, 1);
  assert.equal(first[0].displayName, '朝阳区 · 北京市 · 中国');
  assert.deepEqual(second, first);
});

test('地点搜索失败时优先返回同查询的过期缓存', async () => {
  clearWeatherCaches();
  const first = await searchLocations('缓存地点', {
    now: 1_000,
    fetcher: async () => new Response(JSON.stringify({
      results: [{
        id: 2,
        name: '缓存地点',
        admin1: '测试省',
        country: '中国',
        country_code: 'CN',
        latitude: 31.23,
        longitude: 121.47,
        timezone: 'Asia/Shanghai',
      }],
    }), { status: 200 }),
  });
  const fallback = await searchLocations('缓存地点', {
    now: 1_000 + 12 * 60 * 60_000 + 60 * 60_000,
    fetcher: async () => new Response('upstream unavailable', { status: 502 }),
  });
  assert.deepEqual(fallback, first);
});

test('天气预报只接受指定日期并返回可读字段', async () => {
  clearWeatherCaches();
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    timezone: 'Asia/Shanghai',
    daily: {
      time: ['2026-08-24'],
      weather_code: [61],
      temperature_2m_max: [29.4],
      temperature_2m_min: [22.1],
      precipitation_probability_max: [70],
      wind_speed_10m_max: [18.2],
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const result = await getDailyWeather(
    { latitude: 39.92, longitude: 116.44, timezone: 'Asia/Shanghai' },
    '2026-08-24',
    { fetcher },
  );
  assert.equal(result.description, '有雨');
  assert.equal(result.temperatureMax, 29.4);
  assert.equal(result.precipitationProbabilityMax, 70);
  assert.equal(result.source, 'live');
  assert.equal(result.isStale, false);
  assert.equal(result.cacheAgeMs, 0);
});

test('天气临时 HTTP 失败时最多重试一次并在第二次成功', async () => {
  clearWeatherCaches();
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls += 1;
    if (calls === 1) return new Response('busy', { status: 503 });
    return new Response(JSON.stringify({
      timezone: 'Asia/Shanghai',
      daily: { time: ['2026-08-24'], weather_code: [0] },
    }), { status: 200 });
  };
  const result = await getDailyWeather(
    { latitude: 39.92, longitude: 116.44, timezone: 'Asia/Shanghai' },
    '2026-08-24',
    { fetcher, now: 1_000 },
  );
  assert.equal(calls, 2);
  assert.equal(result.description, '晴');
  assert.equal(result.source, 'live');
});

test('天气临时 HTTP 失败重试耗尽后明确失败', async () => {
  clearWeatherCaches();
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls += 1;
    return new Response('busy', { status: 503 });
  };
  await assert.rejects(
    () => getDailyWeather(
      { latitude: 39.92, longitude: 116.44, timezone: 'Asia/Shanghai' },
      '2026-08-24',
      { fetcher, now: 1_000 },
    ),
    /HTTP 503/,
  );
  assert.equal(calls, 2);
});

test('天气请求失败时使用同地点同日期的过期缓存并标记来源', async () => {
  clearWeatherCaches();
  const location = { latitude: 39.92, longitude: 116.44, timezone: 'Asia/Shanghai' } as const;
  const first = await getDailyWeather(location, '2026-08-24', {
    now: 1_000,
    fetcher: async () => new Response(JSON.stringify({
      timezone: 'Asia/Shanghai',
      daily: { time: ['2026-08-24'], weather_code: [61] },
    }), { status: 200 }),
  });
  const staleAt = 1_000 + 15 * 60_000 + 90 * 60_000;
  const fallback = await getDailyWeather(location, '2026-08-24', {
    now: staleAt,
    fetcher: async () => { throw new Error('network down'); },
  });
  assert.equal(first.source, 'live');
  assert.equal(fallback.source, 'cache');
  assert.equal(fallback.isStale, true);
  assert.equal(fallback.cacheAgeMs, staleAt - 1_000);
  assert.equal(fallback.retrievedAt, new Date(1_000).toISOString());
});

test('天气缓存超过 6 小时后不再降级为过期结果', async () => {
  clearWeatherCaches();
  const location = { latitude: 39.92, longitude: 116.44, timezone: 'Asia/Shanghai' } as const;
  await getDailyWeather(location, '2026-08-24', {
    now: 1_000,
    fetcher: async () => new Response(JSON.stringify({
      timezone: 'Asia/Shanghai',
      daily: { time: ['2026-08-24'], weather_code: [0] },
    }), { status: 200 }),
  });
  await assert.rejects(
    () => getDailyWeather(location, '2026-08-24', {
      now: 1_000 + 15 * 60_000 + 6 * 60 * 60_000 + 1,
      fetcher: async () => { throw new Error('network down'); },
    }),
    /网络请求失败/,
  );
});

test('天气服务超时时明确失败而不是返回虚构结果', async () => {
  clearWeatherCaches();
  const fetcher: typeof fetch = async (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  await assert.rejects(
    () => searchLocations('超时地点', { fetcher, timeoutMs: 5 }),
    /天气服务响应超时/,
  );
});

test('邮件使用同一个明确模型的摄氏日均值，并行请求和普通天气共用结果', async () => {
  clearWeatherCaches();
  const location = { latitude: 52.52, longitude: 13.41, timezone: 'Europe/Berlin' };
  let calls = 0;
  const fetcher: typeof fetch = async input => {
    calls++;
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.searchParams.get('models'), 'best_match,ecmwf_ifs025');
    assert.equal(url.searchParams.get('start_date'), '2026-11-19');
    assert.equal(url.searchParams.get('end_date'), '2026-11-20');
    assert.equal(url.searchParams.get('temperature_unit'), 'celsius');
    return Response.json({
      timezone: location.timezone,
      daily_units: {
        apparent_temperature_min_ecmwf_ifs025: '°C',
        apparent_temperature_max_ecmwf_ifs025: '°C',
        apparent_temperature_mean_ecmwf_ifs025: '°C',
      },
      daily: {
        time: ['2026-11-20', '2026-11-19'],
        weather_code_best_match: [0, 3],
        temperature_2m_max_best_match: [9, 10],
        precipitation_probability_max_best_match: [20, 30],
        apparent_temperature_min_ecmwf_ifs025: [-2, 0],
        apparent_temperature_max_ecmwf_ifs025: [6, 9],
        apparent_temperature_mean_ecmwf_ifs025: [2, 5],
        apparent_temperature_mean_best_match: [1, 99],
      },
    });
  };
  const options = { fetcher, includeApparent: true };
  const values = await Promise.all([getDailyWeather(location, '2026-11-20', options), getDailyWeather(location, '2026-11-20', options)]);
  assert.deepEqual(values[0], values[1]);
  assert.deepEqual(values[0].apparentTemperature, { min: -2, max: 6, changeFromPreviousDay: -3, dataset: 'ecmwf_ifs025' });
  assert.equal(values[0].precipitationProbabilityMax, 20);
  const standard = await getDailyWeather(location, '2026-11-20', { fetcher });
  assert.equal(standard.apparentTemperature, undefined);
  assert.equal(calls, 1);
});

test('昨日数据缺失、单位不一致和夏令时变更时只提供当天体感', async () => {
  const location = { latitude: 40.71, longitude: -74, timezone: 'America/New_York' };
  for (const scenario of [
    { date: '2026-11-20', prior: '2026-11-19', previousMean: null, unit: '°C' },
    { date: '2026-01-01', prior: '2025-12-31', previousMean: 5, unit: '°F' },
    { date: '2026-03-09', prior: '2026-03-08', previousMean: 5, unit: '°C' },
    { date: '2026-11-02', prior: '2026-11-01', previousMean: 5, unit: '°C' },
  ]) {
    clearWeatherCaches();
    const fetcher: typeof fetch = async () => Response.json({
      timezone: location.timezone,
      daily_units: {
        apparent_temperature_min_ecmwf_ifs025: '°C',
        apparent_temperature_max_ecmwf_ifs025: '°C',
        apparent_temperature_mean_ecmwf_ifs025: scenario.unit,
      },
      daily: {
        time: [scenario.prior, scenario.date],
        weather_code_best_match: [3, 0],
        apparent_temperature_min_ecmwf_ifs025: [0, -2],
        apparent_temperature_max_ecmwf_ifs025: [9, 6],
        apparent_temperature_mean_ecmwf_ifs025: [scenario.previousMean, 2],
      },
    });
    const result = await getDailyWeather(location, scenario.date, { fetcher, includeApparent: true });
    assert.deepEqual(result.apparentTemperature, { min: -2, max: 6, changeFromPreviousDay: null, dataset: 'ecmwf_ifs025' }, scenario.date);
  }
});

const coords = { latitude: 35.3, longitude: 110.1, timezone: 'Asia/Shanghai' };
const forecast = (date: string, code = 1) => Response.json({ daily: { time: [date], weather_code: [code] } });
const resultKind = (work: Promise<unknown>) => work.then(() => 'resolved', error => error.kind);

test('weather timeout covers the response body and releases the shared request even if JSON never settles', async t => {
  clearWeatherCaches();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const date = '2029-02-21';
  const seen: AbortSignal[] = [];
  const pending = getDailyWeather(coords, date, { timeoutMs: 20, fetcher: async (_url, init) => {
    seen.push(init!.signal!);
    const response = forecast(date);
    response.json = () => new Promise(() => {});
    return response;
  } });
  const outcome = resultKind(pending);
  await nextTurn();
  for (const ms of [20, 150, 20]) { t.mock.timers.tick(ms); await nextTurn(); }
  assert.equal(await Promise.race([outcome, nextTurn('blocked')]), 'timeout');
  assert.equal(seen.length, 2);
  assert.ok(seen.every(signal => signal.aborted));
  const fresh = await getDailyWeather(coords, date, { fetcher: async () => forecast(date, 61) });
  assert.equal(fresh.weatherCode, 61);
});

test('a body aborted by the request timeout is retried once instead of being reported as malformed JSON', async t => {
  clearWeatherCaches();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const work = searchLocations('合成超时地点', { timeoutMs: 30, fetcher: async (_url, init) => {
    if (++calls === 2) return Response.json({ results: [] });
    const response = new Response();
    response.json = () => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted','AbortError'))));
    return response;
  } });
  const outcome = resultKind(work);
  await nextTurn();
  for (const ms of [30, 150]) { t.mock.timers.tick(ms); await nextTurn(); }
  assert.equal(await outcome, 'resolved');
  assert.deepEqual(await work, []);
  assert.equal(calls, 2);
});

test('weather total budget caps the first attempt and a late response cannot populate the cache', async t => {
  clearWeatherCaches();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const date = '2029-02-22';
  let release!: (response: Response) => void;
  let cancelled = 0;
  const calls: AbortSignal[] = [];
  const work = getDailyWeather(coords, date, { timeoutMs: 4000, totalTimeoutMs: 50,
    fetcher: (_url, init) => { calls.push(init!.signal!); return new Promise(resolve => { release = resolve; }); },
  });
  const outcome = resultKind(work);
  t.mock.timers.tick(50);
  await nextTurn();
  assert.equal(await Promise.race([outcome, nextTurn('blocked')]), 'timeout');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].aborted);
  release(new Response(new ReadableStream({ cancel() { cancelled++; } })));
  await nextTurn();
  assert.equal(cancelled, 1);
  assert.equal((await getDailyWeather(coords, date, { fetcher: async () => forecast(date, 3) })).weatherCode, 3);
});

test('an HTTP error releases the unconsumed body before retrying', async t => {
  clearWeatherCaches();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, cancelled = 0;
  const work = searchLocations('合成请求释放', { fetcher: async () => ++calls === 1
    ? new Response(new ReadableStream({ cancel() { cancelled++; } }), { status: 503 })
    : Response.json({ results: [] }) });
  await nextTurn();
  assert.equal(cancelled, 1);
  t.mock.timers.tick(150);
  assert.deepEqual(await work, []);
  assert.equal(calls, 2);
});

test('weather caller cancellation is isolated and aborts transport only when the last subscriber leaves', async () => {
  clearWeatherCaches();
  const date = '2029-02-23';
  let release!: (response: Response) => void;
  const seen: AbortSignal[] = [];
  const fetcher: typeof fetch = (_url, init) => {
    seen.push(init!.signal!);
    return new Promise(resolve => { release = resolve; });
  };
  const first = new AbortController(), last = new AbortController();
  const one = resultKind(getDailyWeather(coords, date, { fetcher, signal: first.signal }));
  const two = resultKind(getDailyWeather(coords, date, { fetcher, signal: last.signal }));
  first.abort(new Error('private-example'));
  await nextTurn();
  assert.equal(await Promise.race([one, nextTurn('blocked')]), 'cancelled');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].aborted, false);
  last.abort();
  await nextTurn();
  assert.equal(await Promise.race([two, nextTurn('blocked')]), 'cancelled');
  assert.equal(seen[0].aborted, true);
  const live = await getDailyWeather(coords, date, { fetcher: async () => forecast(date, 2) });
  release(forecast(date, 61));
  await nextTurn();
  assert.equal((await getDailyWeather(coords, date, { fetcher })).weatherCode, live.weatherCode);
  assert.equal(live.weatherCode, 2);
  assert.equal(seen.length, 1);
});

test('cancelling a weather retry cannot fall back to stale cache or trigger another request', async t => {
  clearWeatherCaches();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const query = '合成地点撤销';
  const controller = new AbortController();
  await searchLocations(query, { now: 0, fetcher: async () => Response.json({ results: [] }) });
  let calls = 0;
  const options = { now: 13 * 3600_000, signal: controller.signal, fetcher: async () => {
    calls++;
    return new Response(null, { status: 503 });
  } };
  const work = resultKind(searchLocations(query, options));
  await nextTurn();
  controller.abort();
  await nextTurn();
  assert.equal(await Promise.race([work, nextTurn('blocked')]), 'cancelled');
  t.mock.timers.tick(10_000);
  await nextTurn();
  assert.equal(calls, 1);
  assert.equal(await resultKind(searchLocations(query, options)), 'cancelled');
  assert.equal(calls, 1);
});

test('a replacement caller in the same turn cannot inherit an abandoned forecast', async () => {
  clearWeatherCaches();
  const date = '2029-02-24';
  const first = new AbortController();
  let release!: (response: Response) => void;
  const seen: AbortSignal[] = [];
  const fetcher: typeof fetch = (_url, init) => {
    seen.push(init!.signal!);
    return seen.length > 1 ? Promise.resolve(forecast(date, 3)) : new Promise(resolve => { release = resolve; });
  };
  const stopped = resultKind(getDailyWeather(coords, date, { fetcher, signal: first.signal }));
  first.abort();
  const next = getDailyWeather(coords, date, { fetcher });
  release(forecast(date, 61));
  assert.equal(await stopped, 'cancelled');
  assert.equal((await next).weatherCode, 3);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].aborted, true);
  assert.equal(seen[1].aborted, false);
});

test('a cancelled chat reader leaves its mail subscriber and cached weather intact', async () => {
  clearWeatherCaches();
  const date = '2029-02-25';
  const chat = new AbortController();
  const seen: AbortSignal[] = [];
  let release!: (response: Response) => void;
  const fetcher: typeof fetch = (_url, init) => {
    seen.push(init!.signal!);
    return new Promise(resolve => { release = resolve; });
  };
  const first = resultKind(getDailyWeather(coords, date, { fetcher, signal: chat.signal }));
  const other = getDailyWeather(coords, date, { fetcher });
  chat.abort();
  assert.equal(await first, 'cancelled');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].aborted, false);
  release(forecast(date, 61));
  assert.equal((await other).weatherCode, 61);
  assert.equal((await getDailyWeather(coords, date, { fetcher })).weatherCode, 61);
  assert.equal(seen.length, 1);
});
