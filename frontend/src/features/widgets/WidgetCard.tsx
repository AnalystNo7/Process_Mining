import {
  DeleteOutlined,
  DragOutlined,
  FontSizeOutlined,
  QuestionCircleOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Empty,
  InputNumber,
  Popconfirm,
  Popover,
  Select,
  Spin,
  Tooltip,
} from 'antd';
import { useEffect, useRef, useState } from 'react';

import { getWidgetData, updateWidget, type Widget } from '@/api/dashboards';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { getErrorMessage, notifyError } from '@/lib/notify';

import {
  DURATION_ADAPTIVE_TYPES,
  durationGridRows,
} from './durationLayout';
import { DurationBreakdown } from './DurationBreakdownChart';
import { isDurationBreakdownData } from './durationBreakdown';
import { WidgetContent } from './WidgetContent';
import { getWidgetHint } from './widgetHints';

// Виджеты длительности с интерактивными меню «топ-N» и «ранжирование».
const DURATION_CONTROL_TYPES = new Set([
  'operation_durations_boxplot',
  'sojourn_vs_own',
  'duration_bottleneck_heatmap',
]);

// Графиковые виджеты (Plotly), у которых в шапке есть переключатель подписей
// значений. Таблицы, KPI, граф процесса и боксплот (подписи там не информативны)
// — без переключателя.
const LABEL_TOGGLE_TYPES = new Set([
  'bar_chart',
  'line_chart',
  'monthly_dynamics',
  'operations_dynamics',
  'events_per_case_histogram',
  'case_flow_cumulative',
  'heatmap',
  'case_duration_cdf',
  'duration_bottleneck_heatmap',
  'sojourn_vs_own',
]);

const TOP_N_OPTIONS = [10, 15, 20, 30, 50].map((value) => ({
  value,
  label: `Топ-${value}`,
}));

const SORT_BY_OPTIONS = [
  { value: 'frequency', label: 'По частоте' },
  { value: 'duration', label: 'По длительности' },
];

// Теплокарта узких мест: статистика для цвета/ранжирования. Среднее полезно,
// когда медиана = 0 (много мгновенных событий start==end).
const STAT_OPTIONS = [
  { value: 'median', label: 'Медиана' },
  { value: 'mean', label: 'Среднее' },
];

// Теплокарта узких мест: число столбцов (разрезов) по оси X — иначе при многих
// департаментах/исполнителях подписи снизу не читаются.
const COL_N_OPTIONS = [5, 10, 15, 20, 30].map((value) => ({
  value,
  label: `Столбцов: ${value}`,
}));

const DYNAMICS_TITLES: Record<string, string> = {
  День: 'Динамика по дням',
  Неделя: 'Динамика по неделям',
  Квартал: 'Динамика по кварталам',
  Год: 'Динамика по годам',
};

export function WidgetCard({
  widget,
  onDelete,
  editing = false,
  onAutoHeight,
  scope,
  batchData,
}: {
  widget: Widget;
  onDelete: (id: number) => void;
  editing?: boolean;
  /** Сообщает родителю желаемую высоту ячейки (строк сетки) под число операций. */
  onAutoHeight?: (widgetId: number, rows: number) => void;
  scope?: object;
  batchData?: { data?: Record<string, unknown>; isLoading: boolean; isError: boolean };
}) {
  const queryClient = useQueryClient();
  const hasControls = DURATION_CONTROL_TYPES.has(widget.widget_type);
  const isBreakdown = widget.widget_type === 'duration_breakdown';
  const isBoxplot = widget.widget_type === 'operation_durations_boxplot';
  const cardRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!isBreakdown);
  useEffect(() => {
    if (visible || !cardRef.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [visible]);
  const isHeatmap = widget.widget_type === 'duration_bottleneck_heatmap';
  // CDF длительности кейсов: цель SLA (часы) редактируется прямо в шапке
  // карточки и сохраняется в config виджета (линия SLA на графике следует
  // за этим значением).
  const isCdf = widget.widget_type === 'case_duration_cdf';
  const defaultSlaHours =
    typeof widget.config.sla_target_hours === 'number'
      ? widget.config.sla_target_hours
      : 24;
  const [slaHours, setSlaHours] = useState<number>(defaultSlaHours);
  // Подписи значений на графике: локальное состояние карточки (на сервер не
  // сохраняется), по умолчанию скрыты.
  const supportsLabels = LABEL_TOGGLE_TYPES.has(widget.widget_type);
  const [showLabels, setShowLabels] = useState(false);

  const rowSize = widget.config.row_size === 'compact' || widget.config.row_size === 'large'
    ? widget.config.row_size : 'normal';
  const rowSizeMutation = useMutation({
    mutationFn: (size: string) => updateWidget(widget.id, {
      config: { ...widget.config, row_size: size },
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['dashboard', widget.dashboard_id] }),
    onError: (error) => notifyError(getErrorMessage(error)),
  });

  const slaMutation = useMutation({
    mutationFn: (hours: number) =>
      updateWidget(widget.id, {
        config: { ...widget.config, sla_target_hours: hours },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['widget-data', widget.id] });
      void queryClient.invalidateQueries({
        queryKey: ['dashboard', widget.dashboard_id],
      });
    },
    onError: (error) => notifyError(getErrorMessage(error)),
  });

  // Сохраняем SLA только если значение изменилось (по blur/Enter, не на ввод).
  const commitSla = () => {
    if (slaHours != null && slaHours !== defaultSlaHours) {
      slaMutation.mutate(slaHours);
    }
  };
  // Дефолты меню берём из config виджета (топ-N и ранжирование). Для боксплота
  // и sojourn ранжирование по умолчанию — по частоте; у теплокарт — из config.
  const defaultLimit =
    typeof widget.config.limit === 'number' ? widget.config.limit : 15;
  const defaultSortBy =
    typeof widget.config.sort_by === 'string' ? widget.config.sort_by : 'frequency';
  const defaultStat =
    typeof widget.config.stat === 'string' ? widget.config.stat : 'median';
  const defaultColLimit =
    typeof widget.config.col_limit === 'number' ? widget.config.col_limit : 10;
  const [limit, setLimit] = useState<number>(defaultLimit);
  const [sortBy, setSortBy] = useState<string>(defaultSortBy);
  const [stat, setStat] = useState<string>(defaultStat);
  const [colLimit, setColLimit] = useState<number>(defaultColLimit);

  const overrides = hasControls
    ? { limit, sort_by: sortBy, ...(isHeatmap ? { stat, col_limit: colLimit } : {}) }
    : isBreakdown ? { duration_breakdown: true } : {};
  const widgetQuery = useQuery({
    queryKey: ['widget-data', widget.id, scope, overrides],
    queryFn: ({ signal }) => getWidgetData(widget.id, {
      ...overrides, use_dashboard_period: true, boxplot_summary: isBoxplot || undefined,
    }, signal),
    enabled: batchData === undefined && visible,
    // T43.1: при ошибке (таймаут, 500) не ретраим бесконечно — сразу
    // покажем Empty с сообщением, чтобы пользователь не сидел на <Spin />.
    retry: 1,
  });
  const { data, isLoading, isError } = batchData ?? widgetQuery;
  const dynamicsTitle = widget.widget_type === 'monthly_dynamics' && widget.title === 'Динамика по месяцам'
    ? DYNAMICS_TITLES[String(data?.x_label)] : undefined;
  const title = dynamicsTitle ?? widget.title;

  // Адаптивная высота карточки под число операций (виджеты длительности):
  // считаем nOps из данных и сообщаем родителю желаемую высоту ячейки сетки.
  const isAdaptive = DURATION_ADAPTIVE_TYPES.has(widget.widget_type);
  useEffect(() => {
    if (!isAdaptive || !onAutoHeight || !data) return;
    const d = data as {
      y_categories?: unknown[];
      traces?: unknown[];
      rows?: unknown[];
    };
    const nOps =
      d.y_categories?.length ?? d.traces?.length ?? d.rows?.length ?? 0;
    onAutoHeight(
      widget.id,
      durationGridRows(widget.widget_type, nOps, widget.grid_height),
    );
  }, [
    data,
    isAdaptive,
    onAutoHeight,
    widget.id,
    widget.widget_type,
    widget.grid_height,
  ]);

  const hint = getWidgetHint(widget.widget_type, widget.config);

  return (
    <Card
      ref={cardRef}
      size="small"
      className="widget-card"
      title={
        <span
          className={editing ? 'widget-drag-handle' : undefined}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            cursor: editing ? 'move' : 'default',
            userSelect: 'none',
          }}
        >
          {editing ? <DragOutlined style={{ color: 'var(--gpc-gray-400)' }} /> : null}
          {title}
          {hint ? (
            <Popover
              title={title}
              content={<div style={{ maxWidth: 320 }}>{hint}</div>}
            >
              <QuestionCircleOutlined
                style={{ color: 'var(--gpc-gray-400)', cursor: 'help' }}
                // Клик/перетаскивание иконки не должно запускать drag карточки.
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              />
            </Popover>
          ) : null}
        </span>
      }
      style={{
        width: '100%',
        height: '100%',
        outline: editing ? '1px dashed var(--gpc-blue)' : undefined,
      }}
      styles={{
        body: {
          height: 'calc(100% - var(--widget-head-h))',
          overflow: 'auto',
          display: 'flex',
          flexDirection: 'column',
        },
      }}
      extra={
        isCdf || hasControls || supportsLabels || editing ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {isCdf ? (
              <span
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                // Клик/ввод в поле не должен запускать перетаскивание карточки.
                onMouseDown={(e) => e.stopPropagation()}
              >
                <span style={{ fontSize: 12, color: 'var(--gpc-gray-400)' }}>SLA</span>
                <InputNumber
                  size="small"
                  min={0}
                  addonAfter="ч"
                  style={{ width: 110 }}
                  value={slaHours}
                  onChange={(value) => setSlaHours(value ?? 0)}
                  onBlur={commitSla}
                  onPressEnter={commitSla}
                />
              </span>
            ) : null}
            {hasControls ? (
              <>
                <Select
                  size="small"
                  value={limit}
                  onChange={setLimit}
                  options={TOP_N_OPTIONS}
                  style={{ width: 88 }}
                />
                <Select
                  size="small"
                  value={sortBy}
                  onChange={setSortBy}
                  options={SORT_BY_OPTIONS}
                  style={{ width: 150 }}
                />
                {widget.widget_type === 'operation_durations_boxplot' && (
                  <Select size="small" aria-label="Высота строк" title="Высота строк"
                    value={rowSize} disabled={rowSizeMutation.isPending}
                    onChange={(size) => rowSizeMutation.mutate(size)}
                    options={[
                      { value: 'compact', label: 'Компактно' },
                      { value: 'normal', label: 'Обычно' },
                      { value: 'large', label: 'Крупно' },
                    ]} />
                )}
                {isHeatmap ? (
                  <>
                    <Select
                      size="small"
                      value={stat}
                      onChange={setStat}
                      options={STAT_OPTIONS}
                      style={{ width: 110 }}
                    />
                    <Select
                      size="small"
                      value={colLimit}
                      onChange={setColLimit}
                      options={COL_N_OPTIONS}
                      style={{ width: 130 }}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {supportsLabels ? (
              <Tooltip title={showLabels ? 'Скрыть подписи значений' : 'Показать подписи значений'}>
                <Button
                  type="text"
                  size="small"
                  icon={<FontSizeOutlined />}
                  aria-label="Подписи значений"
                  aria-pressed={showLabels}
                  // Клик по кнопке не должен запускать перетаскивание карточки.
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => setShowLabels((v) => !v)}
                  style={{
                    color: showLabels ? 'var(--gpc-blue)' : 'var(--gpc-gray-400)',
                    background: showLabels ? 'var(--gpc-sky-50)' : undefined,
                  }}
                />
              </Tooltip>
            ) : null}
            {editing ? (
              <Popconfirm
                title="Удалить виджет?"
                okText="Удалить"
                cancelText="Отмена"
                onConfirm={() => onDelete(widget.id)}
              >
                <Button type="text" size="small" danger icon={<DeleteOutlined />} />
              </Popconfirm>
            ) : null}
          </span>
        ) : undefined
      }
    >
      {isLoading || !visible ? (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <Spin />
        </div>
      ) : isError || !data ? (
        <Empty description="Не удалось загрузить данные" />
      ) : (
        <ErrorBoundary fallback={<Empty description="Не удалось отобразить виджет" />}>
          {isBreakdown ? (
            isDurationBreakdownData(data) ? (
              <DurationBreakdown data={data} />
            ) : (
              <>
                <Alert type="info" message="Для просмотра отдельных операций обновите API." />
                {Array.isArray(data.cells) && Array.isArray(data.x_categories) &&
                  Array.isArray(data.y_categories) && (
                    <WidgetContent type="duration_bottleneck_heatmap" data={data} />
                  )}
              </>
            )
          ) : (
            <WidgetContent
              type={widget.widget_type} data={data} showLabels={showLabels} rowSize={rowSize}
              boxplot={isBoxplot ? { widgetId: widget.id, limit, sortBy, scope } : undefined}
            />
          )}
        </ErrorBoundary>
      )}
    </Card>
  );
}
