import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKIN_DEFAULT, formatCheckinHomeSubtitle, type CheckinConfig } from '../src/utils/checkin.js';

function subtitle(time: string, config: Partial<CheckinConfig>, timezone = 'Asia/Shanghai') {
  return formatCheckinHomeSubtitle({
    startsAt: new Date('2026-12-05T' + time + ':00+08:00').toISOString(),
    config: { ...CHECKIN_DEFAULT, ...config },
  }, timezone);
}

test('check-in subtitles follow local planned meal times at every boundary', () => {
  for (const [time, meal] of [
    ['00:00', '夜宵'], ['04:59', '夜宵'], ['05:00', '早餐'], ['07:30', '早餐'], ['10:29', '早餐'],
    ['10:30', '午餐'], ['12:00', '午餐'], ['14:59', '午餐'], ['15:00', '加餐'], ['16:59', '加餐'],
    ['17:00', '晚餐'], ['18:00', '晚餐'], ['20:59', '晚餐'], ['21:00', '夜宵'], ['23:59', '夜宵'],
  ]) assert.equal(subtitle(time, { icon: 'meal' }), time + ' · ' + meal);
  assert.equal(subtitle('12:00', { category: '饮食' }), '12:00 · 午餐');
  assert.equal(subtitle('18:00', { name: '饮食记录' }), '18:00 · 晚餐');
  assert.equal(subtitle('07:30', { icon: 'meal' }, 'America/Los_Angeles'), '15:30 · 加餐');
  assert.equal(subtitle('08:00', { icon: 'meal' }, 'UTC'), '00:00 · 夜宵');
});

test('check-in subtitles describe early, midday and evening care or medication', () => {
  for (const [time, wash, care, medicine] of [
    ['11:59', '早间洗漱', '早间护理', '早间用药'],
    ['12:00', '日间护理', '日间护理', '午间用药'],
    ['17:59', '日间护理', '日间护理', '午间用药'],
    ['18:00', '晚间洗漱', '晚间护理', '晚间用药'],
    ['22:30', '晚间洗漱', '晚间护理', '晚间用药'],
  ]) {
    assert.equal(subtitle(time, { icon: 'care', name: '早晚刷牙' }), time + ' · ' + wash);
    assert.equal(subtitle(time, { icon: 'care', name: '护肤' }), time + ' · ' + care);
    assert.equal(subtitle(time, { icon: 'medicine' }), time + ' · ' + medicine);
  }
});

test('custom check-ins use a distinct category, a short first description line, or just the time', () => {
  assert.equal(subtitle('09:10', { name: '喝水', category: ' 健康 ', description: '喝一杯水' }), '09:10 · 健康');
  assert.equal(subtitle('09:10', { name: '喝水', category: '喝水', description: ' 补充水分\r\n第二行 ' }), '09:10 · 补充水分');
  assert.equal(subtitle('09:10', { description: '字'.repeat(25) }), '09:10 · ' + '字'.repeat(24) + '…');
  assert.equal(subtitle('09:10', { name: 'Yoga', category: ' yoga ', description: ' ' }), '09:10');
});
