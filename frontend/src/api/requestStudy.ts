import type {
  DurationDetailsPage,
  DurationGroupSelection,
} from '@/features/widgets/DurationBreakdownChart';
import type {
  DurationDimension,
  DurationGroup,
  DurationOrder,
} from '@/features/widgets/durationBreakdown';
import { apiClient } from './client';

export interface RequestStats {
  count: number;
  mean: number | null;
  median: number | null;
  p90: number | null;
  late: number;
  outside: number;
  sla: number | null;
}

export type StudyDates = [string, string];
export type StudyPeriod = 'latest_week' | 'custom' | 'all';

export interface StudyFilters {
  period: StudyPeriod;
  date_from?: string;
  date_to?: string;
  process?: string;
  department?: string;
  employee?: string;
  cell_from?: string;
  cell_to?: string;
  weekly?: boolean;
  weighted?: boolean;
}

interface StudySummary {
  period: StudyDates | null;
  stats: RequestStats & { requests: number };
  comparison: (RequestStats & {
    department: string;
    kind: string;
    reference: number | null;
    adjusted: number | null;
    delta: number | null;
  })[];
  staff: (RequestStats & { department: string; employee: string })[];
  heatmap: { department: string; day: string; count: number; mean: number; late: number }[];
  durations: Record<DurationDimension, DurationGroup[]>;
  options: { processes: string[]; departments: string[]; employees: string[] };
}

export async function getStudySummary(
  projectId: number,
  vdId: number,
  filters: StudyFilters,
  signal: AbortSignal
) {
  const { data } = await apiClient.get<StudySummary>(
    `/projects/${projectId}/virtual-datasets/${vdId}/analytics/request-study`,
    { params: filters, signal }
  );
  return data;
}

export async function getStudyTasks(
  projectId: number,
  vdId: number,
  filters: StudyFilters,
  group: DurationGroupSelection,
  order: DurationOrder,
  page: number,
  signal: AbortSignal
) {
  const { data } = await apiClient.get<DurationDetailsPage>(
    `/projects/${projectId}/virtual-datasets/${vdId}/analytics/request-study/tasks`,
    {
      params: { ...filters, group_by: group.dimension, group_name: group.name, order, page },
      signal,
    }
  );
  return data;
}
