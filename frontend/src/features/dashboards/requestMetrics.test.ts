import { describe, expect, it } from 'vitest';
import { group, metrics, standardized, type Task } from './requestMetrics';

function task(process: string, seconds: number): Task {
  return { process, seconds, request: 'R', day: '2026-10-01', late: false, department: 'D', employee: 'E' };
}

describe('Сроки обращений', () => {
  const tasks = [task('A', 0), task('A', 60), task('B', 300)];
  it('учитывает нулевые рабочие минуты и интерполирует P90', () => {
    expect(metrics(tasks)).toMatchObject({ count: 3, mean: 120, median: 60, p90: 252, outside: 1 });
  });
  it('сохраняет веса всей выгрузки при выборе подразделения', () => {
    const population = group(tasks, r => r.process);
    expect(standardized([task('A', 60), task('B', 300)], population)).toBe(140);
    expect(standardized([task('B', 300)], population)).toBeNaN();
  });
});
