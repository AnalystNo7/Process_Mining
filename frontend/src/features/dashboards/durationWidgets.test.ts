import { expect, it } from 'vitest';
import type { Widget } from '@/api/dashboards';
import { displayWidgets } from './durationWidgets';

it('объединяет штатную пару в позиции верхней карточки и оставляет пользовательскую', () => {
  const upper: Widget = {
    id: 2,
    dashboard_id: 1,
    widget_type: 'duration_bottleneck_heatmap',
    title: 'Узкие места',
    config: { dimension: 'department', stat: 'mean' },
    tab: 'process.duration',
    local_filters: null,
    use_global_filters: true,
    grid_x: 0,
    grid_y: 1,
    grid_width: 12,
    grid_height: 8,
  };
  const lower = {
    ...upper,
    id: 3,
    grid_y: 9,
    title: 'Узкие места по исполнителю',
    config: { dimension: 'resource', stat: 'median' },
  };
  const custom = { ...lower, id: 4, config: { ...lower.config, limit: 30 } };
  expect(displayWidgets([lower, upper, custom], 'standard_pm')).toEqual([
    {
      ...upper,
      widget_type: 'duration_breakdown',
      title: 'Длительность по подразделениям и сотрудникам',
    },
    custom,
  ]);
});
