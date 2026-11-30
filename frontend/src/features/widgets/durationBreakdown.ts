export const DURATION_BREAKDOWN_TITLE = 'Длительность по подразделениям и сотрудникам';

export interface DurationEvent {
  case_id: string;
  task_id: string | null;
  activity: string;
  department: string | null;
  employee: string | null;
  started_at: string;
  finished_at: string;
  calendar_seconds: number;
  working_seconds: number;
}

export interface DurationBreakdownData {
  events: DurationEvent[];
  departments: (string | null)[];
  employees: (string | null)[];
  is_request: boolean;
}

export function durationData(events: DurationEvent[], is_request: boolean): DurationBreakdownData {
  return {
    events,
    departments: [...new Set(events.map((row) => row.department || null))],
    employees: [...new Set(events.map((row) => row.employee || null))],
    is_request,
  };
}

type TimeMode = 'working_seconds' | 'calendar_seconds';
type Dimension = 'department' | 'employee';
export type DurationOrder = 'desc' | 'asc';

export function summarizeDurations(
  events: DurationEvent[],
  names: (string | null)[],
  dimension: Dimension,
  mode: TimeMode,
  order: DurationOrder
) {
  const groups = new Map(names.map((name) => [name, { name, count: 0, total: 0 }]));
  for (const event of events) {
    const group = groups.get(event[dimension] || null);
    if (group) {
      group.total += event[mode];
      group.count++;
    }
  }
  return [...groups.values()]
    .map(({ name, count, total }) => ({ name, count, seconds: count ? total / count : null }))
    .sort((a, b) => {
      if (a.seconds == null || b.seconds == null) {
        return Number(a.seconds == null) - Number(b.seconds == null);
      }
      const difference = order === 'desc' ? b.seconds - a.seconds : a.seconds - b.seconds;
      return difference || (a.name ?? '').localeCompare(b.name ?? '', 'ru');
    });
}
