import { describe, expect, it } from 'vitest';
import { group, metrics, standardized, withTaskDuration, type Task } from './requestMetrics';

function task(process: string, seconds: number): Task {
  return {
    process,
    seconds,
    request: 'R',
    day: '2026-10-01',
    late: false,
    department: 'D',
    employee: 'E',
  };
}

describe('Сроки обращений', () => {
  const tasks = [task('A', 0), task('A', 60), task('B', 300)];
  it('учитывает нулевые рабочие минуты и интерполирует P90', () => {
    expect(metrics(tasks)).toMatchObject({ count: 3, mean: 120, median: 60, p90: 252, outside: 1 });
  });
  it('сохраняет веса всей выгрузки при выборе подразделения', () => {
    const population = group(tasks, (r) => r.process);
    expect(standardized([task('A', 60), task('B', 300)], population)).toBe(140);
    expect(standardized([task('B', 300)], population)).toBeNaN();
  });
});

it('сохраняет рабочее время и идентификатор обращения в старом ответе API', () => {
  expect(withTaskDuration(task('A', 0))).toMatchObject({
    activity: 'A',
    case_id: 'R',
    working_seconds: 0,
    calendar_seconds: null,
    task_id: null,
    started_at: null,
    finished_at: null,
  });
  expect(
    withTaskDuration({ ...task('A', 60), task_id: '123', calendar_seconds: 90 })
  ).toMatchObject({ task_id: '123', calendar_seconds: 90, working_seconds: 60 });
});
