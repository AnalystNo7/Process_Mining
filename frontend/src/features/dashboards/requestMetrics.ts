import type { DurationEvent } from '@/features/widgets/durationBreakdown';

export interface Task {
  request: string;
  process: string;
  employee: string;
  department: string;
  day: string;
  seconds: number;
  late: boolean;
}

export function withTaskDuration(task: Task & Partial<DurationEvent>): Task & DurationEvent {
  return {
    ...task,
    case_id: task.request,
    activity: task.process,
    task_id: task.task_id ?? null,
    started_at: task.started_at ?? null,
    finished_at: task.finished_at ?? null,
    calendar_seconds: task.calendar_seconds ?? null,
    working_seconds: task.seconds,
  };
}

export function group<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row);
    const bucket = groups.get(name);
    if (bucket) bucket.push(row);
    else groups.set(name, [row]);
  }
  return groups;
}

export function average(rows: Task[]) {
  return rows.reduce((sum, r) => sum + r.seconds, 0) / rows.length;
}

export function metrics(rows: Task[]) {
  const values = rows.map((r) => r.seconds).sort((a, b) => a - b);
  const percentile = (p: number) => {
    const index = (values.length - 1) * p;
    const left = Math.floor(index);
    return values[left] + (index - left) * (values[Math.ceil(index)] - values[left]);
  };
  const count = rows.length;
  const late = rows.filter((r) => r.late).length;
  const outside = rows.filter((r) => r.seconds === 0).length;
  return {
    count,
    mean: average(rows),
    median: percentile(0.5),
    p90: percentile(0.9),
    sla: (100 * (count - late)) / count,
    late,
    outside,
  };
}

export function standardized(rows: Task[], population: Map<string, Task[]>) {
  const groups = group(rows, (r) => r.process);
  let sum = 0;
  let count = 0;
  for (const [process, tasks] of population) {
    const subgroup = groups.get(process);
    if (!subgroup) return NaN;
    sum += average(subgroup) * tasks.length;
    count += tasks.length;
  }
  return sum / count;
}
