import type { Widget } from '@/api/dashboards';
import { DURATION_BREAKDOWN_TITLE } from '@/features/widgets/durationBreakdown';

function isLegacy(widget: Widget) {
  return (
    widget.tab === 'process.duration' &&
    widget.widget_type === 'duration_bottleneck_heatmap' &&
    widget.use_global_filters &&
    Object.keys(widget.local_filters ?? {}).length === 0
  );
}

function matchesDefaults(widget: Widget, defaults: Record<string, readonly unknown[]>) {
  return Object.entries(widget.config ?? {}).every(([key, value]) => defaults[key]?.includes(value));
}

export function displayWidgets(widgets: Widget[], templateKind: string): Widget[] {
  if (templateKind !== 'standard_pm') return widgets;
  const legacy = widgets.filter(isLegacy);
  const defaults = {
    activity_level: ['raw'],
    sort_by: ['frequency'],
    limit: [15],
    col_limit: [10],
  };
  const department = legacy.filter(
    (widget) =>
      widget.title === 'Узкие места' &&
      matchesDefaults(widget, { ...defaults, dimension: ['department'], stat: ['mean'] })
  );
  const employee = legacy.filter(
    (widget) =>
      widget.title === 'Узкие места по исполнителю' &&
      widget.config?.dimension === 'resource' &&
      matchesDefaults(widget, { ...defaults, dimension: ['resource'], stat: ['median'] })
  );
  const pair =
    department.length === 1 && employee.length === 1
      ? [department[0], employee[0]].sort((a, b) => a.grid_y - b.grid_y || a.id - b.id)
      : [];
  const canonical = legacy.filter(
    (widget) =>
      [
        'Узкие места: топ-10 операций по длительности',
        'Узкие места: длительность по операциям',
      ].includes(widget.title) &&
      widget.config?.dimension === 'department' &&
      matchesDefaults(widget, {
        activity_level: ['raw'],
        dimension: ['department'],
        sort_by: ['duration'],
        limit: [10],
      })
  );
  const upper = pair[0] ?? (canonical.length === 1 ? canonical[0] : undefined);
  if (!upper) return widgets;
  return widgets
    .filter((widget) => widget.id !== pair[1]?.id)
    .map((widget) =>
      widget.id === upper.id
        ? { ...widget, widget_type: 'duration_breakdown', title: DURATION_BREAKDOWN_TITLE }
        : widget
    );
}
