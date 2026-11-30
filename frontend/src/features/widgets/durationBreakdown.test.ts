import { describe, expect, it } from 'vitest';
import {
  durationData,
  isDurationBreakdownData,
  summarizeDurations,
  type DurationEvent,
} from './durationBreakdown';

function event(department: string, activity: string, seconds: number): DurationEvent {
  return {
    department,
    activity,
    case_id: 'same-contract',
    task_id: null,
    employee: 'employee',
    started_at: '',
    finished_at: '',
    calendar_seconds: seconds + 30,
    working_seconds: seconds,
  };
}

describe('Сравнение длительности', () => {
  const events = [
    event('A', 'одна операция', 90),
    event('A', 'другая операция', 0),
    event('A', 'другая операция', 0),
    event('B', 'другая операция', 90),
    event('C', 'другая операция', 0),
  ];

  it('усредняет каждое событие, включая повторные операции договора', () => {
    expect(
      summarizeDurations(
        events,
        durationData(events, false).departments,
        'department',
        'working_seconds',
        'desc'
      )
    ).toEqual([
      { name: 'B', seconds: 90, count: 1 },
      { name: 'A', seconds: 30, count: 3 },
      { name: 'C', seconds: 0, count: 1 },
    ]);
  });

  it('отличает ноль от отсутствия задач и оставляет пустые группы в конце', () => {
    expect(
      summarizeDurations(
        events.slice(0, 2),
        ['B', 'A', 'C'],
        'department',
        'calendar_seconds',
        'asc'
      )
    ).toEqual([
      { name: 'A', seconds: 75, count: 2 },
      { name: 'B', seconds: null, count: 0 },
      { name: 'C', seconds: null, count: 0 },
    ]);
  });
});

it('отличает ответ теплокарты старого API от данных новой диаграммы', () => {
  expect(isDurationBreakdownData({ cells: [], x_categories: [], y_categories: [] })).toBe(false);
  const current = durationData([event('A', 'Операция', 30)], false);
  expect(isDurationBreakdownData(current)).toBe(true);
  expect(isDurationBreakdownData({ ...current, events: [null] })).toBe(false);
});
