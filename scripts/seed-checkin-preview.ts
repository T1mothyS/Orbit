/** Synthetic history for the isolated Orbit UI preview. */
import { withPersistenceTransaction } from '../server/persistence.js';
import { checkinInstanceId, saveCheckinRecord, writeCheckinProject } from '../server/checkin-store.js';
import { addDateDays, dateInZone } from '../server/orbit-time.js';
import { parseScheduleStart } from '../server/schedule-time.js';
import { CHECKIN_DEFAULT, CHECKIN_TEMPLATES, type CheckinValues } from '../src/utils/checkin.js';

export function seedCheckinPreview(userId: string, now = new Date()) {
  const timezone = 'Asia/Shanghai', today = dateInZone(now, timezone);
  const first = addDateDays(today.slice(0, 7) + '-01', -45);
  const definitions = [
    { ...CHECKIN_DEFAULT, name: '喝一杯水', category: '日常', times: ['00:00'], windowMinutes: 1440 },
    { ...CHECKIN_DEFAULT, ...CHECKIN_TEMPLATES[0], times: ['00:05', '18:30'], windowMinutes: 1380 },
    { ...CHECKIN_DEFAULT, ...CHECKIN_TEMPLATES[1], times: ['07:30'], windowMinutes: 100 },
    { ...CHECKIN_DEFAULT, ...CHECKIN_TEMPLATES[2], times: ['10:00'] },
  ];
  withPersistenceTransaction(() => {
    const created = parseScheduleStart(first + 'T00:00', timezone)!;
    const projects = definitions.map(config => writeCheckinProject(userId, config, undefined, created));
    for (let day = first, index = 0; day < today; day = addDateDays(day, 1), index++) {
      for (const [track, project] of projects.entries()) {
        if (!project.config.weekdays.includes(new Date(day + 'T12:00:00Z').getUTCDay())) continue;
        for (const [slot, time] of project.config.times.entries()) {
          const sample = track === 3 ? Math.floor(index / 7) : index;
          if ((sample + 2 * track + slot) % (track === 0 ? 11 : 7) === 0) continue;
          const at = parseScheduleStart(day + 'T' + time, timezone)!;
          const outcome = ((index + track + slot) % 13 === 0 ? 'offTarget' : 'completed') as CheckinValues['outcome'];
          saveCheckinRecord(userId, {
            projectId: project.projectId,
            instanceId: checkinInstanceId(project.id, day, time),
            outcome,
            numberValue: track === 2 ? Math.round((65.3 + Math.sin(index / 3) * .5 - index * .032) * 10) / 10 : track === 3 ? Math.round((81 - index * .04) * 10) / 10 : null,
            choices: track === 1 ? [index % 3 === 0 ? '主食' : '蛋白质', index % 4 === 0 ? '饮品' : '蔬菜'] : [],
          }, undefined, new Date(+at + 16 * 60_000));
        }
      }
      if (index % 4 === 0) saveCheckinRecord(userId, { projectId: projects[1].projectId, outcome: 'completed', choices: ['零食'], note: '合成的计划外加餐' },
        undefined, parseScheduleStart(day + 'T15:30', timezone)!);
    }
  });
}
