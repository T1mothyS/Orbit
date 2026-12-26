import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DOT_SCHEMA, inspect } from './dot-once.js';

// An explicit request reserves a separate slot. Retries must keep the same slot,
// even when a client regenerates the wording after a lost response.
const update = z.number().int().min(1).max(99);
export const dailyEditionSchema = {
  ...DOT_SCHEMA, properties: { ...DOT_SCHEMA.properties, update: { type: 'integer', minimum: 1, maximum: 99 } },
};

export function inspectEdition(input: unknown) {
  const { update: number, ...draft } = z.object({ update: update.optional() }).passthrough().parse(input);
  const checked = inspect(draft);
  const suffix = number ? ' · 加更 ' + number : '';
  const body = checked.body.replace('\n', suffix + '\n');
  return { ...checked, body, number, contentHash: createHash('sha256').update(body).digest('hex') };
}

export function parseEdition(body: string) {
  const [heading, ...parts] = body.split('\n\n');
  const match = /^# AI 与科技日报 · (\d{4}-\d{2}-\d{2})(?: · 加更 ([1-9]\d?))?$/.exec(heading);
  if (!match || !parts.length || parts.length % 4 || parts.length > 108) return null;
  const items = [];
  for (let i = 0; i < parts.length; i += 4) {
    const prefix = '## ' + (1 + i / 4) + '. ';
    const source = /^\[([^\]\n]+)\]\((https:\/\/[^\s()]+)\) · (\S+)$/.exec(parts[i + 3]);
    if (!parts[i].startsWith(prefix) || !parts[i + 2].startsWith('为什么值得看 · ') ||
        !source || !Number.isFinite(Date.parse(source[3]))) return null;
    items.push({ title: parts[i].slice(prefix.length), summary: parts[i + 1],
      why: parts[i + 2].slice('为什么值得看 · '.length), publisher: source[1], url: source[2], time: source[3] });
  }
  return { date: match[1], title: heading.slice(2), number: Number(match[2] || 0), items };
}
export type Edition = NonNullable<ReturnType<typeof parseEdition>>;

export function publicationHours(edition: Edition) {
  const hours = Array<number>(24).fill(0);
  for (const item of edition.items) hours[new Date(Date.parse(item.time) + 8 * 3600000).getUTCHours()]++;
  return hours;
}
