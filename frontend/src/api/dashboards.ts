import { apiClient } from './client';

export interface Widget {
  id: number;
  dashboard_id: number;
  widget_type: string;
  title: string;
  config: Record<string, unknown>;
  tab: string;
  local_filters: Record<string, unknown> | null;
  use_global_filters: boolean;
  grid_x: number;
  grid_y: number;
  grid_width: number;
  grid_height: number;
}

export interface Dashboard {
  id: number;
  virtual_dataset_id: number;
  name: string;
  description: string | null;
  global_filters: Record<string, unknown>;
  effective_filters?: Record<string, unknown>;
  applied_slice_id: number | null;
  layout: unknown[];
  template_kind: string;
  created_by: number;
  created_at: string;
  widgets: Widget[];
}

export interface DashboardBrief {
  id: number;
  name: string;
  created_by: number;
  created_at: string;
}

export interface WidgetCreatePayload {
  widget_type: string;
  title: string;
  config?: Record<string, unknown>;
  tab?: string;
  grid_width?: number;
  grid_height?: number;
}

export async function listDashboards(
  projectId: number,
  vdId: number
): Promise<{ items: DashboardBrief[]; total: number }> {
  const { data } = await apiClient.get<{ items: DashboardBrief[]; total: number }>(
    `/projects/${projectId}/virtual-datasets/${vdId}/dashboards`
  );
  return data;
}

export async function createDashboard(
  projectId: number,
  vdId: number,
  payload: { name: string; description?: string | null }
): Promise<Dashboard> {
  const { data } = await apiClient.post<Dashboard>(
    `/projects/${projectId}/virtual-datasets/${vdId}/dashboards`,
    payload
  );
  return data;
}

export async function getDashboard(dashboardId: number): Promise<Dashboard> {
  const { data } = await apiClient.get<Dashboard>(`/dashboards/${dashboardId}`);
  return data;
}

export async function deleteDashboard(dashboardId: number): Promise<void> {
  await apiClient.delete(`/dashboards/${dashboardId}`);
}

export async function updateDashboard(
  dashboardId: number,
  payload: {
    name?: string;
    description?: string | null;
    global_filters?: Record<string, unknown>;
  }
): Promise<Dashboard> {
  const { data } = await apiClient.patch<Dashboard>(
    `/dashboards/${dashboardId}`,
    payload
  );
  return data;
}

export async function addWidget(
  dashboardId: number,
  payload: WidgetCreatePayload
): Promise<Widget> {
  const { data } = await apiClient.post<Widget>(
    `/dashboards/${dashboardId}/widgets`,
    payload
  );
  return data;
}

export async function deleteWidget(widgetId: number): Promise<void> {
  await apiClient.delete(`/widgets/${widgetId}`);
}

export async function updateWidget(
  widgetId: number,
  payload: {
    title?: string;
    config?: Record<string, unknown>;
    tab?: string;
  },
): Promise<Widget> {
  const { data } = await apiClient.patch<Widget>(`/widgets/${widgetId}`, payload);
  return data;
}

export interface WidgetLayoutItem {
  id: number;
  grid_x: number;
  grid_y: number;
  grid_width: number;
  grid_height: number;
}

export async function updateDashboardLayout(
  dashboardId: number,
  items: WidgetLayoutItem[]
): Promise<Dashboard> {
  const { data } = await apiClient.patch<Dashboard>(
    `/dashboards/${dashboardId}/widgets/layout`,
    { widgets: items }
  );
  return data;
}

export async function getWidgetData(
  widgetId: number,
  params?: { limit?: number; sort_by?: string; stat?: string; col_limit?: number; duration_breakdown?: boolean; use_dashboard_period?: boolean; boxplot_summary?: boolean },
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  // T43.1: явный таймаут 30 сек — чтобы зависший виджет не держал
  // <Spin /> бесконечно (на крупных DFG раньше уходило в timeout
  // молча).
  // params — временные переопределения (топ-N, ранжирование) из меню виджета.
  const { data } = await apiClient.get<Record<string, unknown>>(
    `/widgets/${widgetId}/data`,
    { timeout: 30_000, params, signal },
  );
  return data;
}

export async function getOverviewData(dashboardId: number, signal?: AbortSignal) {
  const { data } = await apiClient.get<Record<number, Record<string, unknown>>>(
    `/dashboards/${dashboardId}/overview-data`, { timeout: 30_000, signal },
  );
  return data;
}

export interface BoxplotSettings {
  widgetId: number;
  limit: number;
  sortBy: string;
  scope?: object;
}

interface BoxplotPage {
  total: number;
  page: number;
  page_size: number;
}

interface BoxplotPoints extends BoxplotPage {
  series: { name: string; values: number[]; after: number }[];
}

interface BoxplotOutside extends BoxplotPage {
  items: { name: string; value: number }[];
}

async function fetchBoxplotPage<T>(
  settings: BoxplotSettings, params: Record<string, number | boolean>, signal: AbortSignal,
) {
  const { data } = await apiClient.get<T>(`/widgets/${settings.widgetId}/boxplot-points`, {
    params: { ...params, limit: settings.limit, sort_by: settings.sortBy, use_dashboard_period: true },
    signal, timeout: 30_000,
  });
  return data;
}

export function getBoxplotWindow(
  settings: BoxplotSettings, low: number, high: number, page: number, signal: AbortSignal,
) {
  return fetchBoxplotPage<BoxplotPoints>(settings, { low, high, page }, signal);
}

export function getBoxplotOutside(settings: BoxplotSettings, page: number, signal: AbortSignal) {
  return fetchBoxplotPage<BoxplotOutside>(settings, { outside: true, page }, signal);
}
