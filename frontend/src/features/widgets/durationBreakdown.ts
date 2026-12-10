export const DURATION_BREAKDOWN_TITLE = 'Длительность по подразделениям и сотрудникам';

export interface DurationEvent {
  case_id: string;
  task_id: string | null;
  activity: string;
  department: string | null;
  employee: string | null;
  started_at: string | null;
  finished_at: string | null;
  calendar_seconds: number | null;
  working_seconds: number;
}

export interface DurationBreakdownData {
  events: DurationEvent[];
  departments: (string | null)[];
  employees: (string | null)[];
  is_request: boolean;
}

export function isDurationBreakdownData(value: unknown): value is DurationBreakdownData {
  if (typeof value !== 'object' || value === null) return false;
  const { events, departments, employees, is_request } = value as Partial<DurationBreakdownData>;
  const isName = (name: unknown) => typeof name === 'string' || name === null;
  return (
    typeof is_request === 'boolean' &&
    Array.isArray(departments) &&
    departments.every(isName) &&
    Array.isArray(employees) &&
    employees.every(isName) &&
    Array.isArray(events) &&
    events.every(
      (event) =>
        event != null &&
        typeof event.case_id === 'string' &&
        typeof event.activity === 'string' &&
        isName(event.task_id) &&
        isName(event.department) &&
        isName(event.employee) &&
        isName(event.started_at) &&
        isName(event.finished_at) &&
        Number.isFinite(event.working_seconds) &&
        (Number.isFinite(event.calendar_seconds) || (is_request && event.calendar_seconds === null))
    )
  );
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
export type DurationDimension = 'department' | 'employee';
export type DurationOrder = 'desc' | 'asc';

export interface DurationGroup {
  name: string | null;
  count: number;
  seconds: number | null;
}

export function sortDurationGroups(groups: DurationGroup[], order: DurationOrder) {
  return [...groups].sort((a, b) => {
    if (a.seconds == null || b.seconds == null) {
      return Number(a.seconds == null) - Number(b.seconds == null);
    }
    const difference = order === 'desc' ? b.seconds - a.seconds : a.seconds - b.seconds;
    return difference || (a.name ?? '').localeCompare(b.name ?? '', 'ru');
  });
}

export function summarizeDurations(
  events: DurationEvent[],
  names: (string | null)[],
  dimension: DurationDimension,
  mode: TimeMode,
  order: DurationOrder
) {
  const groups = new Map(names.map((name) => [name, { name, count: 0, total: 0 }]));
  for (const event of events) {
    const group = groups.get(event[dimension] || null);
    const seconds = event[mode];
    if (group && seconds !== null) {
      group.total += seconds;
      group.count++;
    }
  }
  return sortDurationGroups([...groups.values()].map(({ name, count, total }) => ({
    name, count, seconds: count ? total / count : null,
  })), order);
}
