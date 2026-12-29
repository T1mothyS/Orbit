import type { Schedule } from '../components/calendar/schedule-types';

// New items have no server timestamps until the first save.
type ComparedSchedule = Schedule | Omit<Schedule, 'created_at' | 'updated_at'>;
type Scalar = 'title' | 'location' | 'notes' | 'category' | 'priority';
export type ScheduleField = Scalar | 'timing';
export type ScheduleChoices = Partial<Record<ScheduleField, 'mine' | 'latest'>>;
const fields: ScheduleField[] = ['title', 'timing', 'location', 'notes', 'category', 'priority'];

// Only the date counts on an all-day entry. Some responses normalize
// its date key to midnight when saving a reminder.
function point(value: string | undefined, allDay: boolean) {
  return allDay ? value?.slice(0, 10) || '' : value || '';
}

function value(s: ComparedSchedule, key: ScheduleField) {
  if (key !== 'timing') return s[key] ?? '';
  return JSON.stringify([s.type, !!s.is_unscheduled, s.all_day,
    s.is_unscheduled ? '' : point(s.start_time, s.all_day),
    point(s.end_time, s.all_day), s.reminders, s.is_repeated, s.repeat_rule || '']);
}

export function sameScheduleEdit(a: ComparedSchedule, b: ComparedSchedule) {
  return a.id === b.id && a.calendar_id === b.calendar_id && a.is_completed === b.is_completed
    && fields.every(key => value(a, key) === value(b, key));
}

// A type change alters which dates, reminders and repetition are valid.
// Keep these together, and never copy bookkeeping or completion fields.
export function compareSchedule(base: Schedule, draft: Schedule, latest: Schedule, choices: ScheduleChoices) {
  const merged = { ...latest };
  // The existing write contract clears reminder offsets on a timed → all-day transition,
  // even if an older all-day draft had custom reminders.
  const clearsReminder = draft.all_day && !latest.all_day && !latest.is_unscheduled
    && (draft.reminders.length > 0 || latest.reminders.length > 0);
  const changes = fields.flatMap(field => {
    const mine = value(draft, field), current = value(latest, field);
    if (mine === current) return [];
    const before = value(base, field);
    const conflict = before !== mine && before !== current;
    const choice = conflict ? choices[field] : before === mine ? 'latest' : 'mine';
    if (choice === 'mine') {
      if (field === 'timing') {
        merged.type = draft.type;
        merged.all_day = draft.all_day;
        if (draft.is_unscheduled === undefined) delete merged.is_unscheduled;
        else merged.is_unscheduled = draft.is_unscheduled;
        merged.start_time = draft.is_unscheduled ? latest.start_time : draft.start_time;
        if (draft.end_time === undefined) delete merged.end_time;
        else merged.end_time = draft.end_time;
        merged.reminders = clearsReminder ? [] : draft.reminders;
        if (draft.is_unscheduled) {
          merged.is_repeated = false;
          merged.repeat_rule = '';
        }
      } else Object.assign(merged, { [field]: draft[field] });
    }
    return [{ field, choice, conflict }];
  });
  const ready = changes.every(change => change.choice !== undefined);
  const aligned = ready && sameScheduleEdit(merged, latest);
  return { merged, changes, ready, aligned, clearsReminder };
}
