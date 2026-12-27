import type { Timer } from '../../api/types';
import { t } from '../../i18n';

export const DAY = 86_400;
/** Largest first. */
export const UNITS = [
  { seconds: 604_800, name: 'weeks' },
  { seconds: DAY, name: 'days' },
  { seconds: 3_600, name: 'hours' },
  { seconds: 60, name: 'minutes' },
  { seconds: 1, name: 'seconds' },
] as const;
/** The longest time myMPD accepts: 12 weeks. */
export const MAX_INTERVAL = 7_257_600;

export type Repeat = 'daily' | 'custom' | 'once' | 'delete';

export function repeatOf(interval: number): Repeat {
  if (interval === 0) return 'once';
  if (interval < 0) return 'delete';
  return interval === DAY ? 'daily' : 'custom';
}

/** Splits an interval into the largest unit that fits evenly, such as 2 hours. */
export function splitInterval(interval: number): { count: number; unit: (typeof UNITS)[number] } {
  const unit = UNITS.find(({ seconds }) => interval >= seconds && interval % seconds === 0) ?? UNITS[4];
  return { count: interval / unit.seconds, unit };
}

const twoDigits = (value: number) => String(value).padStart(2, '0');
export const startTime = ({ startHour, startMinute }: Pick<Timer, 'startHour' | 'startMinute'>) =>
  `${twoDigits(startHour)}:${twoDigits(startMinute)}`;

/** When a timer runs, in words. */
export function describeSchedule(timer: Pick<Timer, 'interval' | 'startHour' | 'startMinute' | 'weekdays'>): string {
  const time = startTime(timer);
  const everyDay = timer.weekdays.every(Boolean);
  const days = t.timers.days.filter((_day, index) => timer.weekdays[index]).join(', ');
  switch (repeatOf(timer.interval)) {
    case 'once':
    case 'delete':
      return t.timers.onceAt(time);
    case 'daily':
      return everyDay ? t.timers.dailyAt(time) : t.timers.daysAt(days, time);
    case 'custom': {
      const { count, unit } = splitInterval(timer.interval);
      const schedule = t.timers.everyFrom(count, unit.name, time);
      return everyDay ? schedule : `${schedule} (${days})`;
    }
  }
}

export function describeAction({ action, subaction, playlist }: Timer): string {
  if (action === 'script') return t.timers.runs(subaction);
  if (subaction === 'stopplay') return t.timers.stop;
  if (subaction === 'startplay') return playlist ? t.timers.plays(playlist) : t.timers.start;
  return subaction;
}
