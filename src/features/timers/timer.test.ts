import { expect, it } from 'vitest';
import { describeSchedule, repeatOf, splitInterval } from './timer';

it('splits intervals into the largest unit that fits', () => {
  const split = (interval: number) => {
    const { count, unit } = splitInterval(interval);
    return `${count} ${unit.name}`;
  };
  expect([604_800, 172_800, 7_200, 5_400, 90].map(split)).toEqual([
    '1 weeks', '2 days', '2 hours', '90 minutes', '90 seconds',
  ]);
  expect([-1, 0, 86_400, 3_600].map(repeatOf)).toEqual(['delete', 'once', 'daily', 'custom']);
});

it('describes when a timer runs', () => {
  const all = Array<boolean>(7).fill(true);
  const describe = (interval: number, weekdays = all) =>
    describeSchedule({ interval, weekdays, startHour: 7, startMinute: 5 });
  const weekend = all.map((_day, index) => index > 4);
  expect(describe(86_400)).toBe('Every day at 07:05');
  expect(describe(86_400, weekend)).toBe('Sat, Sun at 07:05');
  expect(describe(3_600, weekend)).toBe('Every hour from 07:05 (Sat, Sun)');
  expect(describe(7_200)).toBe('Every 2 hours from 07:05');
  expect(describe(0)).toBe('Once at 07:05');
});
