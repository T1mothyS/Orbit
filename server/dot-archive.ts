import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { validateDailyReportMediaBuffer } from './daily-report-media-service.js';
import { pictureSubjects, topicPattern } from './dot-topics.js';
import type { DotStory } from '../src/utils/dot-reader.js';

// A small, manually reviewed library accompanies the release. Its credits and
// individual image licenses travel with it, independently of the code license.
const source = new URL('../public/dot-library/', import.meta.url);
const root = existsSync(source) ? source : new URL('../dist/dot-library/', import.meta.url);
const record = z.strictObject({
  subjects: z.array(z.string().min(2).max(60)).min(1).transform(terms => terms.map(topicPattern)),
  photo: z.strictObject({
    filename: z.string().regex(/^[0-9a-f]{64}\.jpg$/),
    author: z.string().min(1).max(180),
    caption: z.string().min(1).max(300).startsWith('资料照'),
    page: z.url().startsWith('https://commons.wikimedia.org/wiki/File:'),
    license: z.string().regex(/^CC (?:BY|BY-SA) (?:2\.0|2\.5|3\.0|4\.0)$/),
    licenseUrl: z.url().startsWith('https://creativecommons.org/licenses/'),
  }).refine(p => p.licenseUrl === 'https://creativecommons.org/licenses/' +
    p.license.slice(3).toLowerCase().replace(' ','/') + '/'),
});

let library: z.infer<typeof record>[] | undefined;
export function archivePhoto(story: DotStory, used: Set<string>) {
  library ??= z.array(record).max(100).parse(JSON.parse(readFileSync(new URL('credits.json',root),'utf8')).records);
  const words = pictureSubjects(story);
  const matches = library.flatMap(({subjects,photo})=>{
    if (used.has(photo.filename) || used.has(photo.page)) return [];
    const positions = subjects.map(s=>words.search(s)).filter(i=>i>=0);
    return positions.length ? [{photo,position:Math.min(...positions)}] : [];
  }).sort((a,b)=>a.position-b.position);
  for (const {photo} of matches) {
    const bytes = readFileSync(new URL(photo.filename,root));
    if (validateDailyReportMediaBuffer(bytes,'image/jpeg').filename!==photo.filename) throw Error('DOT_ARCHIVE_MISMATCH');
    used.add(photo.filename);
    used.add(photo.page);
    return {photo,bytes};
  }
}
