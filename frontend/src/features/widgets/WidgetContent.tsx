import { useMemo, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { Alert, Button, Empty, Modal, Pagination, Slider, Space, Spin, Table, Typography, type TableColumnsType } from 'antd';
import type { Data, Layout } from 'plotly.js';

import type { CytoscapeElement } from '@/api/analytics';
import { getBoxplotOutside, getBoxplotWindow, type BoxplotSettings } from '@/api/dashboards';
import { Plot } from '@/components/Plot';
import { ProcessGraph } from '@/components/ProcessGraph';
import { formatDuration } from '@/lib/format';
import { CHART, PLOT_BASE, SCALE_DURATION, SCALE_FREQUENCY } from '@/styles/chartTheme';
import {
  DEFAULT_PAGE_SIZE,
  TABLE_PAGE_SIZE_OPTIONS_STR,
  TWO_STATE_SORT_DIRECTIONS,
} from '@/lib/table';

import { durationPlotHeight } from './durationLayout';
import { boxplotLanes } from './boxplotLanes';
import { Pill } from '@/components/Pill';
import { SLA_STATUS, statusView } from '@/lib/status';

/**
 * T49: общий конфиг пагинации для табличных виджетов дашборда.
 * Селектор «20 / 50 / 100 / 500» строк, автоскрытие на одной странице.
 */
const TABLE_PAGINATION_BIG = {
  defaultPageSize: DEFAULT_PAGE_SIZE,
  showSizeChanger: true,
  pageSizeOptions: TABLE_PAGE_SIZE_OPTIONS_STR,
  hideOnSinglePage: true,
} as const;

interface XYPoint {
  x: string;
  y: number;
}

const BASE_LAYOUT: Partial<Layout> = {
  ...PLOT_BASE,
  margin: { l: 56, r: 16, t: 16, b: 48 },
  autosize: true,
};

// Plot занимает всю доступную высоту/ширину карточки. WidgetCard.body — flex-колонка
// (см. WidgetCard.tsx); снаружи Plot обёрнут в `PlotBox` с flex:1, чтобы Plotly
// получал реальную высоту контейнера и пересчитывал размеры через useResizeHandler.
const PLOT_STYLE = { width: '100%', height: '100%' };
const PLOT_CONFIG = { displayModeBar: false, responsive: true };

const PLOT_BOX_STYLE: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  width: '100%',
};

function PlotBox({ children }: { children: React.ReactNode }) {
  return <div style={PLOT_BOX_STYLE}>{children}</div>;
}

// Блок фиксированной (адаптивной) высоты для виджетов длительности: график
// получает явную высоту под число операций; при превышении карточки тело
// карточки (overflow:auto) скроллит. flexShrink:0 — не даём flex сжать его.
function TallPlotBox({
  height,
  children,
}: {
  height: number;
  children: React.ReactNode;
}) {
  return <div style={{ width: '100%', height, flexShrink: 0 }}>{children}</div>;
}

/** Обрезает длинную подпись до max символов с многоточием. Полное имя
 * показывается в подсказке (hover) — см. виджеты длительности. */
function truncateLabel(s: string, max = 32): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Равномерные засечки 0..maxValue (сек) с человекочитаемыми подписями.
 * Заменяет сырые секунды на оси д/ч/м/с. */
function durationTicks(
  maxValue: number,
  count = 6,
): { tickvals: number[]; ticktext: string[] } {
  const top = maxValue > 0 ? maxValue : 1;
  const tickvals = Array.from({ length: count }, (_, i) => (top * i) / (count - 1));
  return { tickvals, ticktext: tickvals.map((v) => formatDuration(v)) };
}

// --- Подписи значений (кнопка-переключатель в шапке карточки, см. WidgetCard) ---
// Состояние локальное, по умолчанию выключено. Ниже — общие поля трейсов,
// которые подмешиваются только при showLabels=true; иначе трейсы не меняются.

const LABEL_FONT_SIZE = 11;
// Белый ореол вокруг подписей линии: в комбо-графиках они ложатся поверх
// столбцов, и без него оранжевый/голубой текст на синем не читается.
const LABEL_HALO = [1, 1, 2, 2, 3, 3, 4].map((r) => `0 0 ${r}px #fff`).join(', ');

/** Затемняет цвет #RRGGBB на долю k (0..1): подпись остаётся «цвета линии»,
 * но светлые серии (оранжевая, голубая) читаются на белом ореоле. */
function darken(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) * (1 - k));
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

/** Число для подписи: русская локаль (пробел — разделитель тысяч), не более
 * 2 знаков после запятой. Пропуск (null) — без подписи. */
function fmtLabel(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v)
    ? ''
    : v.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

/** Подписи над столбцами: просто число. hoverinfo без «text» — иначе подпись
 * продублируется в подсказке (у трейсов с hovertemplate hoverinfo игнорируется). */
function barLabels(values: (number | null)[], show: boolean) {
  return show
    ? {
        text: values.map(fmtLabel),
        textposition: 'outside',
        textfont: { size: LABEL_FONT_SIZE },
        cliponaxis: false,
        hoverinfo: 'x+y+name',
      }
    : {};
}

/** Подписи над точками линии. texts — тот же формат, что в подсказке
 * (line_text), либо числа y. Цвет — как у линии, чтобы в комбо-графиках
 * подписи линии не путались с подписями столбцов. Режим mode дополняется
 * флагом «text» в самом трейсе. */
function lineLabels(
  texts: string[],
  color: string,
  show: boolean,
  position: 'top center' | 'bottom center' | 'top left' = 'top center',
) {
  return show
    ? {
        text: texts,
        textposition: position,
        textfont: {
          size: LABEL_FONT_SIZE,
          color: darken(color, 0.25),
          weight: 600,
          shadow: LABEL_HALO,
        },
        cliponaxis: false,
        hoverinfo: 'x+y+name',
      }
    : {};
}

/** Копия layout с отступом сверху под подписи над самыми высокими
 * столбцами/точками. Всегда новый объект: Plotly мутирует переданный layout
 * (дописывает xaxis/yaxis с типом и range), и общий BASE_LAYOUT, отданный
 * напрямую, «заражал» осями соседние графики при перерисовке. */
function labelsLayout(layout: Partial<Layout>, show: boolean): Partial<Layout> {
  const t = layout.margin?.t ?? 0;
  return { ...layout, margin: { ...layout.margin, t: show ? Math.max(t, 28) : t } };
}

function BarOrLine({
  data,
  mode,
  showLabels = false,
}: {
  data: { data: XYPoint[]; x_label: string; y_label: string };
  mode: 'bar' | 'line';
  showLabels?: boolean;
}) {
  const ys = data.data.map((p) => p.y);
  const trace = {
    x: data.data.map((p) => p.x),
    y: ys,
    type: mode === 'bar' ? 'bar' : 'scatter',
    mode:
      mode === 'line' ? (showLabels ? 'lines+markers+text' : 'lines+markers') : undefined,
    marker: { color: CHART.primary },
    ...(mode === 'bar'
      ? barLabels(ys, showLabels)
      : lineLabels(ys.map(fmtLabel), CHART.primary, showLabels)),
  };
  return (
    <PlotBox>
      <Plot
        data={[trace] as Data[]}
        layout={labelsLayout(BASE_LAYOUT, showLabels)}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

function MonthlyDynamics({
  data,
  showLabels = false,
}: {
  data: {
    data: XYPoint[];
    line_data: XYPoint[];
    line_text?: string[];
  };
  showLabels?: boolean;
}) {
  const barYs = data.data.map((p) => p.y);
  const lineYs = data.line_data.map((p) => p.y);
  const traces = [
    {
      x: data.data.map((p) => p.x),
      y: barYs,
      type: 'bar',
      name: 'Операции',
      marker: { color: CHART.primary },
      ...barLabels(barYs, showLabels),
    },
    {
      x: data.line_data.map((p) => p.x),
      y: lineYs,
      type: 'scatter',
      mode: showLabels ? 'lines+markers+text' : 'lines+markers',
      yaxis: 'y2',
      line: { color: CHART.secondary },
      showlegend: false,
      text: data.line_text,
      hovertemplate: '%{text}<extra></extra>',
      // Подпись линии — тот же текст, что в подсказке (line_text, «2ч 15м»).
      ...lineLabels(data.line_text ?? lineYs.map(fmtLabel), CHART.secondary, showLabels),
    },
  ];
  const layout: Partial<Layout> = {
    ...labelsLayout(BASE_LAYOUT, showLabels),
    showlegend: true,
    legend: { orientation: 'h' },
    yaxis2: {
      overlaying: 'y',
      side: 'right',
    },
  };
  return (
    <PlotBox>
      <Plot
        data={traces as Data[]}
        layout={layout}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

function Heatmap({
  data,
  showLabels = false,
}: {
  data: { cells: { x: string; y: string; value: number }[] };
  showLabels?: boolean;
}) {
  const xs = Array.from(new Set(data.cells.map((c) => c.x))).sort();
  const ys = Array.from(new Set(data.cells.map((c) => c.y))).sort();
  const lookup = new Map(data.cells.map((c) => [`${c.x}|${c.y}`, c.value]));
  const z = ys.map((y) => xs.map((x) => lookup.get(`${x}|${y}`) ?? 0));
  // Подпись ячейки — её значение (z); цвет текста Plotly подбирает под фон.
  const labels = showLabels
    ? { texttemplate: '%{z}', textfont: { size: LABEL_FONT_SIZE } }
    : {};
  return (
    <PlotBox>
      <Plot
        data={
          [
            { type: 'heatmap', x: xs, y: ys, z, colorscale: SCALE_FREQUENCY, ...labels },
          ] as Data[]
        }
        // Копия, а не сам BASE_LAYOUT: Plotly мутирует layout (см. labelsLayout).
        layout={{ ...BASE_LAYOUT }}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

interface ReworkRow {
  activity: string;
  total: number;
  repeats: number;
  rework_pct: number;
}

function ReworkTable({ data }: { data: { rows: ReworkRow[]; global_rework_pct: number } }) {
  const columns: TableColumnsType<ReworkRow> = [
    {
      title: 'Операция',
      dataIndex: 'activity',
      key: 'activity',
      sorter: (a, b) => a.activity.localeCompare(b.activity, 'ru'),
    },
    {
      title: 'Всего',
      dataIndex: 'total',
      key: 'total',
      width: 90,
      sorter: (a, b) => a.total - b.total,
    },
    {
      title: 'Повторов',
      dataIndex: 'repeats',
      key: 'repeats',
      width: 100,
      sorter: (a, b) => a.repeats - b.repeats,
    },
    {
      title: '% повторов',
      dataIndex: 'rework_pct',
      key: 'rework_pct',
      width: 120,
      sorter: (a, b) => a.rework_pct - b.rework_pct,
      render: (value: number) => `${value.toFixed(1)}%`,
    },
  ];
  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        Глобальный уровень повторов: {data.global_rework_pct.toFixed(2)}%
      </Typography.Paragraph>
      <Table
        rowKey="activity"
        size="small"
        columns={columns}
        dataSource={data.rows}
        sortDirections={TWO_STATE_SORT_DIRECTIONS}
      pagination={TABLE_PAGINATION_BIG}
      />
    </div>
  );
}

interface ResourceRow {
  resource: string;
  n_cases: number;
  n_events: number;
  avg_own_duration_seconds: number;
  n_unique_activities: number;
}

function ResourceTable({ data }: { data: { rows: ResourceRow[] } }) {
  const columns: TableColumnsType<ResourceRow> = [
    {
      title: 'Ресурс',
      dataIndex: 'resource',
      key: 'resource',
      sorter: (a, b) => a.resource.localeCompare(b.resource, 'ru'),
    },
    {
      title: 'Кейсов',
      dataIndex: 'n_cases',
      key: 'n_cases',
      width: 90,
      sorter: (a, b) => a.n_cases - b.n_cases,
    },
    {
      title: 'Операций',
      dataIndex: 'n_events',
      key: 'n_events',
      width: 100,
      sorter: (a, b) => a.n_events - b.n_events,
    },
    {
      title: 'Ср. длительность',
      dataIndex: 'avg_own_duration_seconds',
      key: 'avg',
      width: 150,
      sorter: (a, b) => a.avg_own_duration_seconds - b.avg_own_duration_seconds,
      render: (value: number) => formatDuration(value),
    },
    {
      title: 'Операций (уник.)',
      dataIndex: 'n_unique_activities',
      key: 'n_unique_activities',
      width: 140,
      sorter: (a, b) => a.n_unique_activities - b.n_unique_activities,
    },
  ];
  return (
    <Table
      rowKey="resource"
      size="small"
      columns={columns}
      dataSource={data.rows}
      sortDirections={TWO_STATE_SORT_DIRECTIONS}
      pagination={TABLE_PAGINATION_BIG}
    />
  );
}

interface SlaRow {
  activity: string;
  role: string;
  total_events: number;
  events_with_sla: number;
  overdue_count: number;
  compliance_pct: number | null;
  target_pct: number;
  status: string;
}

function SlaTable({
  data,
}: {
  data: { rows: SlaRow[]; overall_compliance_pct: number | null };
}) {
  const columns: TableColumnsType<SlaRow> = [
    {
      title: 'Операция',
      dataIndex: 'activity',
      key: 'activity',
      sorter: (a, b) => a.activity.localeCompare(b.activity, 'ru'),
    },
    {
      title: 'Роль',
      dataIndex: 'role',
      key: 'role',
      sorter: (a, b) => a.role.localeCompare(b.role, 'ru'),
    },
    {
      title: 'Просрочено',
      dataIndex: 'overdue_count',
      key: 'overdue',
      width: 110,
      sorter: (a, b) => a.overdue_count - b.overdue_count,
    },
    {
      title: 'Соответствие',
      dataIndex: 'compliance_pct',
      key: 'compliance',
      width: 130,
      sorter: (a, b) => (a.compliance_pct ?? -1) - (b.compliance_pct ?? -1),
      render: (value: number | null) => (value == null ? '—' : `${value.toFixed(1)}%`),
    },
    {
      title: 'Статус',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      sorter: (a, b) => a.status.localeCompare(b.status),
      render: (status: string) => (
        <Pill tone={statusView(SLA_STATUS, status).tone}>
          {statusView(SLA_STATUS, status).label}
        </Pill>
      ),
    },
  ];
  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        Общее соответствие SLA:{' '}
        {data.overall_compliance_pct == null
          ? '—'
          : `${data.overall_compliance_pct.toFixed(2)}%`}
      </Typography.Paragraph>
      <Table
        rowKey={(row) => `${row.activity}|${row.role}`}
        size="small"
        columns={columns}
        dataSource={data.rows}
        sortDirections={TWO_STATE_SORT_DIRECTIONS}
      pagination={TABLE_PAGINATION_BIG}
      />
    </div>
  );
}

interface VariantRow {
  trace: string[];
  n_cases: number;
  avg_duration_seconds: number;
}

function TopPaths({ data }: { data: { variants: VariantRow[] } }) {
  const columns: TableColumnsType<VariantRow> = [
    {
      title: 'Маршрут',
      key: 'trace',
      sorter: (a, b) => a.trace.length - b.trace.length,
      render: (_, row) => row.trace.join(' → '),
    },
    {
      title: 'Кейсов',
      dataIndex: 'n_cases',
      key: 'n_cases',
      width: 90,
      sorter: (a, b) => a.n_cases - b.n_cases,
    },
    {
      title: 'Ср. длительность',
      dataIndex: 'avg_duration_seconds',
      key: 'avg',
      width: 150,
      sorter: (a, b) => a.avg_duration_seconds - b.avg_duration_seconds,
      render: (value: number) => formatDuration(value),
    },
  ];
  return (
    <Table
      rowKey={(_, index) => String(index)}
      size="small"
      columns={columns}
      dataSource={data.variants}
      sortDirections={TWO_STATE_SORT_DIRECTIONS}
      pagination={TABLE_PAGINATION_BIG}
    />
  );
}

function OperationsDynamics({
  data,
  showLabels = false,
}: {
  data: { bars: XYPoint[]; line: XYPoint[]; bar_label: string; line_label: string };
  showLabels?: boolean;
}) {
  const barYs = data.bars.map((p) => p.y);
  const lineYs = data.line.map((p) => p.y);
  const traces = [
    {
      x: data.bars.map((p) => p.x),
      y: barYs,
      type: 'bar',
      name: data.bar_label,
      marker: { color: CHART.primary },
      ...barLabels(barYs, showLabels),
    },
    {
      x: data.line.map((p) => p.x),
      y: lineYs,
      type: 'scatter',
      mode: showLabels ? 'lines+markers+text' : 'lines+markers',
      name: data.line_label,
      yaxis: 'y2',
      line: { color: CHART.series[2] },
      ...lineLabels(lineYs.map(fmtLabel), CHART.series[2], showLabels),
    },
  ];
  const layout: Partial<Layout> = {
    ...labelsLayout(BASE_LAYOUT, showLabels),
    showlegend: true,
    legend: { orientation: 'h' },
    yaxis: { title: { text: 'Кол-во операций' } },
    yaxis2: { overlaying: 'y', side: 'right', title: { text: 'Операций на экз.' } },
  };
  return (
    <PlotBox>
      <Plot
        data={traces as Data[]}
        layout={layout}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

function EventsPerCaseHistogram({
  data,
  showLabels = false,
}: {
  data: { data: { x: number; y: number }[]; x_label: string; y_label: string };
  showLabels?: boolean;
}) {
  const ys = data.data.map((p) => p.y);
  const trace = {
    x: data.data.map((p) => p.x),
    y: ys,
    type: 'bar',
    marker: { color: CHART.series[3] },
    ...barLabels(ys, showLabels),
  };
  const layout: Partial<Layout> = {
    ...labelsLayout(BASE_LAYOUT, showLabels),
    xaxis: { title: { text: data.x_label }, tickmode: 'linear' },
    yaxis: { title: { text: data.y_label } },
  };
  return (
    <PlotBox>
      <Plot
        data={[trace] as Data[]}
        layout={layout}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

function CaseFlow({
  data,
  showLabels = false,
}: {
  data: {
    inflow: XYPoint[];
    outflow: XYPoint[];
    inflow_label: string;
    outflow_label: string;
  };
  showLabels?: boolean;
}) {
  const inYs = data.inflow.map((p) => p.y);
  const outYs = data.outflow.map((p) => p.y);
  const mode = showLabels ? 'lines+text' : 'lines';
  const traces = [
    {
      x: data.inflow.map((p) => p.x),
      y: inYs,
      type: 'scatter',
      mode,
      name: data.inflow_label,
      fill: 'tozeroy',
      line: { color: CHART.primary },
      fillcolor: CHART.fill(CHART.primary, 0.2),
      ...lineLabels(inYs.map(fmtLabel), CHART.primary, showLabels),
    },
    {
      x: data.outflow.map((p) => p.x),
      y: outYs,
      type: 'scatter',
      mode,
      name: data.outflow_label,
      fill: 'tozeroy',
      line: { color: CHART.danger },
      fillcolor: CHART.fill(CHART.danger, 0.2),
      // Завершённые обычно ≤ поступивших: подписи под линией, чтобы не
      // накладывались на подписи верхней кривой.
      ...lineLabels(outYs.map(fmtLabel), CHART.danger, showLabels, 'bottom center'),
    },
  ];
  const layout: Partial<Layout> = {
    ...labelsLayout(BASE_LAYOUT, showLabels),
    showlegend: true,
    legend: { orientation: 'h' },
  };
  return (
    <PlotBox>
      <Plot
        data={traces as Data[]}
        layout={layout}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

interface OperationSummaryShortRow {
  activity: string;
  pct_cases: number;
  avg_own_duration_seconds: number;
  rework_pct: number;
}

function OperationsSummaryShort({
  data,
}: {
  data: { rows: OperationSummaryShortRow[] };
}) {
  const columns: TableColumnsType<OperationSummaryShortRow> = [
    {
      title: 'Операция',
      dataIndex: 'activity',
      key: 'activity',
      width: '45%',
      sorter: (a, b) => a.activity.localeCompare(b.activity, 'ru'),
      onCell: () => ({ style: { whiteSpace: 'normal', wordBreak: 'break-word' } }),
    },
    {
      title: '% в экз.',
      dataIndex: 'pct_cases',
      key: 'pct_cases',
      width: 90,
      align: 'right',
      sorter: (a, b) => a.pct_cases - b.pct_cases,
      render: (value: number) => `${value.toFixed(1)}%`,
    },
    {
      title: 't (avg)',
      dataIndex: 'avg_own_duration_seconds',
      key: 'avg',
      width: 110,
      align: 'right',
      sorter: (a, b) => a.avg_own_duration_seconds - b.avg_own_duration_seconds,
      render: (value: number) => formatDuration(value),
    },
    {
      title: 'Зацикл.',
      dataIndex: 'rework_pct',
      key: 'rework',
      width: 90,
      align: 'right',
      sorter: (a, b) => a.rework_pct - b.rework_pct,
      render: (value: number) => `${value.toFixed(1)}%`,
    },
  ];
  return (
    <Table
      rowKey="activity"
      size="small"
      columns={columns}
      dataSource={data.rows}
      sortDirections={TWO_STATE_SORT_DIRECTIONS}
      pagination={TABLE_PAGINATION_BIG}
    />
  );
}

interface BoxplotTrace {
  name: string;
  y?: number[];
  n: number;
  q1: number;
  median: number;
  q3: number;
  mean: number;
  min: number;
  max: number;
  lowerfence?: number;
  upperfence?: number;
}

type BoxRowSize = 'compact' | 'normal' | 'large';
type DurationWindow = [number, number];

interface BoxplotData {
  traces: BoxplotTrace[];
  full_end?: number;
  typical_end?: number;
  outside_count?: number;
}

function OperationDurationsBoxplot({
  data, rowSize, settings,
}: {
  rowSize: BoxRowSize;
  data: BoxplotData;
  settings?: BoxplotSettings;
}) {
  const [windowRange, setWindowRange] = useState<DurationWindow | null>(null);
  const [sliderRange, setSliderRange] = useState<DurationWindow>();
  const [plotWidth, setPlotWidth] = useState(600);
  const [pointsPage, setPointsPage] = useState(1);
  const [listPage, setListPage] = useState(1);
  const [listOpen, setListOpen] = useState(false);
  const remoteSettings = data.typical_end === undefined ? undefined : settings;
  const fullEnd = data.full_end ?? data.traces.reduce((end, tr) => Math.max(end, tr.max), 1);
  const typicalEnd = useMemo(() => {
    if (data.typical_end !== undefined) return data.typical_end;
    const whisker = data.traces.reduce((end, tr) => {
      const fence = tr.q3 + 1.5 * (tr.q3 - tr.q1);
      return (tr.y ?? []).reduce((upper, value) => value <= fence ? Math.max(upper, value) : upper, end);
    }, 0);
    return Math.min(fullEnd, Math.max(1, whisker * 1.05));
  }, [data, fullEnd]);
  const [left, right] = windowRange && windowRange[1] <= fullEnd ? windowRange : [0, typicalEnd];
  const points = useQuery({
    queryKey: ['boxplot-points', remoteSettings, left, right, pointsPage],
    queryFn: remoteSettings && data.traces.length
      ? ({ signal }) => getBoxplotWindow(remoteSettings, left, right, pointsPage, signal)
      : skipToken,
    staleTime: 60_000,
    retry: false,
  });
  const outside = useQuery({
    queryKey: ['boxplot-outside', remoteSettings, listPage],
    queryFn: remoteSettings && listOpen
      ? ({ signal }) => getBoxplotOutside(remoteSettings, listPage, signal)
      : skipToken,
    staleTime: 60_000,
    retry: false,
  });
  const shownPoints = useMemo(() => {
    if (remoteSettings) {
      return new Map(points.data?.series.map((tr) => [tr.name, tr]));
    }
    return new Map(data.traces.map((tr) => {
      const fence = 1.5 * (tr.q3 - tr.q1);
      const values = (tr.y ?? []).filter((v) => v >= left && v <= right &&
        (v < tr.q1 - fence || v > tr.q3 + fence)).sort((a, b) => a - b);
      const after = (tr.y ?? []).reduce((n, value) => n + Number(value > right), 0);
      return [tr.name, { values, after }];
    }));
  }, [remoteSettings, points.data, data.traces, left, right]);
  const legacyOutside = useMemo(() => (
    remoteSettings ? [] : data.traces.flatMap((tr) => (tr.y ?? [])
      .filter((value) => value > typicalEnd)
      .map((value, index) => ({ key: JSON.stringify([tr.name, index]), name: tr.name, value })))
      .sort((a, b) => b.value - a.value)
  ), [remoteSettings, data.traces, typicalEnd]);

  if (data.traces.length === 0) return <Empty description="Нет данных для построения" />;

  const setWindow = (next: DurationWindow | null) => {
    setSliderRange(undefined);
    setWindowRange(next);
    setPointsPage(1);
  };
  const boxHeight = { compact: 16, normal: 26, large: 40 }[rowSize];
  const spacing = 8;
  const gap = spacing * (right - left) / plotWidth;
  const centers: number[] = [];
  const outX: number[] = [];
  const outY: number[] = [];
  const outText: string[] = [];
  let rowsHeight = 0;
  for (const tr of data.traces) {
    const values = shownPoints.get(tr.name)?.values ?? [];
    const { lanes, count } = boxplotLanes(values, gap);
    const height = Math.max(boxHeight + 18, count * spacing + 12);
    const center = rowsHeight + height / 2;
    centers.push(center);
    rowsHeight += height;
    values.forEach((value, index) => {
      outX.push(value);
      outY.push(center + (lanes[index] - (count - 1) / 2) * spacing);
      outText.push(formatDuration(value));
    });
  }

  const boxes = data.traces.map((tr, index) => ({
    type: 'box',
    name: tr.name,
    ...(tr.y ? { x: tr.y, y0: centers[index] } : {
      y: [centers[index]],
      q1: [tr.q1],
      median: [tr.median],
      q3: [tr.q3],
      mean: [tr.mean],
      lowerfence: [tr.lowerfence],
      upperfence: [tr.upperfence],
    }),
    width: boxHeight,
    orientation: 'h',
    boxmean: true,
    boxpoints: false,
    hoverinfo: 'skip',
    marker: { color: CHART.primary },
    line: { color: CHART.primary },
  }));
  const summaryTrace = {
    type: 'scatter',
    mode: 'markers',
    x: data.traces.map((tr) => tr.median),
    y: centers,
    text: data.traces.map((tr) => tr.name),
    marker: { color: CHART.primary, size: 12, symbol: 'line-ns-open' },
    customdata: data.traces.map((tr) => [
      formatDuration(tr.median), formatDuration(tr.mean), formatDuration(tr.q1),
      formatDuration(tr.q3), formatDuration(tr.min), formatDuration(tr.max), tr.n,
    ]),
    hovertemplate:
      '%{text}<br>медиана: %{customdata[0]}<br>среднее: %{customdata[1]}' +
      '<br>Q1–Q3: %{customdata[2]} – %{customdata[3]}' +
      '<br>мин–макс: %{customdata[4]} – %{customdata[5]}' +
      '<br>событий: %{customdata[6]}<extra></extra>',
    showlegend: false,
  };
  const outlierTrace = {
    type: 'scatter',
    mode: 'markers',
    x: outX,
    y: outY,
    marker: { color: CHART.primary, size: 7, line: { width: 1, color: '#fff' } },
    customdata: outText,
    hovertemplate: 'выброс: %{customdata}<extra></extra>',
    showlegend: false,
  };
  const labels = data.traces.map((tr) => {
    const count = shownPoints.get(tr.name)?.after;
    return truncateLabel(tr.name, 28) + (count ? `  (+${count} →)` : '');
  });
  const tickvals = durationTicks(right - left).tickvals.map((value) => left + value);
  const layout: Partial<Layout> = {
    ...BASE_LAYOUT,
    margin: { l: 200, r: 16, t: 16, b: 48 },
    showlegend: false,
    dragmode: 'zoom',
    xaxis: {
      title: { text: 'Длительность' },
      tickmode: 'array',
      range: [left, right],
      fixedrange: false,
      tickvals,
      ticktext: tickvals.map((value) => formatDuration(value)),
    },
    yaxis: {
      tickmode: 'array',
      tickvals: centers,
      type: 'linear',
      range: [0, rowsHeight],
      fixedrange: true,
      ticktext: labels,
      automargin: true,
    },
  };
  const outsideCount = data.outside_count ?? legacyOutside.length;
  const listed = remoteSettings
    ? (outside.data?.items ?? []).map((item, index) => ({ ...item, key: `${listPage}:${index}` }))
    : legacyOutside;
  return (
    <>
      <Space wrap size="small" style={{ paddingInline: 8 }}>
        <Button size="small" type={left === 0 && right === typicalEnd ? 'primary' : 'default'}
          onClick={() => setWindow(null)}>Типичный диапазон</Button>
        <Button size="small" onClick={() => setWindow([0, fullEnd])}>Весь диапазон</Button>
        <Button size="small" disabled={!outsideCount} onClick={() => { setListPage(1); setListOpen(true); }}>
          За границей типичного диапазона: {outsideCount}
        </Button>
        {remoteSettings && points.isLoading && <Spin size="small" />}
      </Space>
      {points.isError && <Alert type="error" message="Не удалось загрузить выбросы"
        action={<Button size="small" onClick={() => points.refetch()}>Повторить</Button>} />}
      {points.data && points.data.total > points.data.page_size && (
        <Pagination aria-label="Страницы выбросов" current={pointsPage}
          total={points.data.total} pageSize={points.data.page_size} onChange={setPointsPage}
          size="small" showSizeChanger={false} showTotal={(total) => `Выбросов в окне: ${total}`} />
      )}
      <TallPlotBox height={rowsHeight + 64}>
        <Plot
          data={[...boxes, summaryTrace, outlierTrace] as Data[]}
          layout={layout}
          style={PLOT_STYLE}
          config={{ ...PLOT_CONFIG, doubleClick: false }}
          onInitialized={(_, el) => setPlotWidth(Math.max(1, el.clientWidth - 216))}
          onUpdate={(_, el) => setPlotWidth(Math.max(1, el.clientWidth - 216))}
          onRelayout={(event) => {
            const lo = Math.max(0, Number(event['xaxis.range[0]'] ?? event['xaxis.range']?.[0]));
            const hi = Math.min(fullEnd, Number(event['xaxis.range[1]'] ?? event['xaxis.range']?.[1]));
            if (hi > lo && (lo !== left || hi !== right)) setWindow([lo, hi]);
          }}
          useResizeHandler
        />
      </TallPlotBox>
      {fullEnd > typicalEnd && (
        <div style={{ padding: '0 20px 8px' }}>
          <Typography.Text type="secondary">Окно просмотра: {formatDuration(left)} – {formatDuration(right)} из {formatDuration(fullEnd)}</Typography.Text>
          <Slider range={{ draggableTrack: true }} min={0} max={fullEnd}
            step={Math.min(1, typicalEnd / 100)} value={sliderRange ?? [left, right]}
            tooltip={{ formatter: (value) => formatDuration(value ?? 0) }}
            onChange={([lo, hi]: number[]) => setSliderRange([lo, hi])}
            onChangeComplete={([lo, hi]: number[]) => {
              if (hi > lo) setWindow([lo, hi]);
              else setSliderRange(undefined);
            }} />
        </div>
      )}
      <Modal open={listOpen} onCancel={() => setListOpen(false)} footer={null}
        title={`Длительности свыше ${formatDuration(typicalEnd)} · ${outsideCount}`}>
        {outside.isError && <Alert type="error" message="Не удалось загрузить список"
          action={<Button size="small" onClick={() => outside.refetch()}>Повторить</Button>} />}
        <Table size="small" dataSource={listed} rowKey="key" loading={remoteSettings ? outside.isLoading : false}
          pagination={remoteSettings ? {
            current: listPage, total: outside.data?.total ?? outsideCount,
            pageSize: outside.data?.page_size ?? 100, onChange: setListPage, showSizeChanger: false,
          } : TABLE_PAGINATION_BIG}
          columns={[
            { title: 'Операция', dataIndex: 'name' },
            { title: 'Длительность', dataIndex: 'value', render: (v: number) => formatDuration(v) },
          ]} />
      </Modal>
    </>
  );
}

interface CdfPoint {
  x: number;
  y: number;
}

/** Подписи CDF: «12,5%» только в точках, где кривая впервые достигает
 * очередного десятка процентов (10, 20, … 100). Точек бывает до ~500 —
 * подпись у каждой слилась бы в сплошную полосу. */
function cdfLabels(ys: number[]): string[] {
  let nextStep = 10;
  return ys.map((y) => {
    if (y + 1e-9 < nextStep) return '';
    while (nextStep <= y + 1e-9) nextStep += 10;
    return `${y.toFixed(1)}%`;
  });
}

function CaseDurationCdf({
  data,
  showLabels = false,
}: {
  data: {
    points: CdfPoint[];
    sla_target_seconds: number | null;
    pct_within_sla: number | null;
    x_label: string;
    y_label: string;
  };
  showLabels?: boolean;
}) {
  if (!data.points || data.points.length === 0) {
    return <Empty description="Нет данных для построения" />;
  }
  const xs = data.points.map((p) => p.x);
  const ys = data.points.map((p) => p.y);
  const trace = {
    x: xs,
    y: ys,
    type: 'scatter',
    mode: showLabels ? 'lines+text' : 'lines',
    line: { color: CHART.primary, shape: 'hv' },
    customdata: xs.map((v) => formatDuration(v)),
    hovertemplate: '%{y:.1f}% ≤ %{customdata}<extra></extra>',
    // Слева сверху от точки: кривая растёт вправо-вверх, там пусто, и
    // подпись «100.0%» у правого края не обрезается.
    ...lineLabels(cdfLabels(ys), CHART.primary, showLabels, 'top left'),
  };
  const xTicks = durationTicks(Math.max(1, ...xs));
  const layout: Partial<Layout> = {
    ...labelsLayout(BASE_LAYOUT, showLabels),
    yaxis: { title: { text: data.y_label }, range: [0, 100] },
    xaxis: {
      title: { text: 'Длительность' },
      tickmode: 'array',
      tickvals: xTicks.tickvals,
      ticktext: xTicks.ticktext,
    },
  };
  // Вертикальная линия SLA + подпись «X% уложились».
  if (data.sla_target_seconds != null) {
    layout.shapes = [
      {
        type: 'line',
        x0: data.sla_target_seconds,
        x1: data.sla_target_seconds,
        y0: 0,
        y1: 100,
        line: { color: CHART.danger, width: 2, dash: 'dash' },
      },
    ];
    layout.annotations = [
      {
        x: data.sla_target_seconds,
        y: 100,
        yanchor: 'bottom',
        showarrow: false,
        text:
          data.pct_within_sla != null
            ? `SLA ${formatDuration(data.sla_target_seconds)} · ${data.pct_within_sla.toFixed(0)}% уложились`
            : `SLA ${formatDuration(data.sla_target_seconds)}`,
        font: { color: CHART.danger },
      },
    ];
  }
  return (
    <PlotBox>
      <Plot
        data={[trace] as Data[]}
        layout={layout}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </PlotBox>
  );
}

function DurationBottleneckHeatmap({
  data,
  showLabels = false,
}: {
  data: {
    cells: {
      x: string;
      y: string;
      value: number;
      median: number;
      mean: number;
      n: number;
    }[];
    x_categories: string[];
    y_categories: string[];
    x_label: string;
    y_label: string;
  };
  showLabels?: boolean;
}) {
  if (!data.cells || data.cells.length === 0) {
    return <Empty description="Нет данных для построения" />;
  }
  // Операции — по Y (в порядке ранга, топ-1 наверху за счёт reversed),
  // разрез (департамент/исполнитель) — по X. Подписи обеих осей обрезаются,
  // полное имя и статистики (медиана/среднее/n) — в подсказке.
  const ys = data.y_categories;
  const xs = data.x_categories;
  const lookup = new Map(data.cells.map((c) => [`${c.x}|${c.y}`, c]));
  const z = ys.map((y) => xs.map((x) => lookup.get(`${x}|${y}`)?.value ?? null));
  const hovertext = ys.map((y) =>
    xs.map((x) => {
      const c = lookup.get(`${x}|${y}`);
      return c == null
        ? ''
        : `${y}<br>${x}<br>медиана: ${formatDuration(c.median)}` +
            `<br>среднее: ${formatDuration(c.mean)}<br>событий: ${c.n}`;
    }),
  );
  // Подпись ячейки — её значение (z), но не в сырых секундах, а как на шкале
  // цвета: «2ч 15м». Подсказка живёт в hovertext, поэтому text свободен.
  const labels = showLabels
    ? {
        text: z.map((row) => row.map((v) => (v == null ? '' : formatDuration(v)))),
        texttemplate: '%{text}',
        textfont: { size: LABEL_FONT_SIZE },
      }
    : {};
  // Шкала цвета в человекочитаемых единицах: 4 равномерные засечки.
  const vals = data.cells.map((c) => c.value);
  const mn = Math.min(...vals);
  const mx = Math.max(...vals);
  const tickvals = [0, 1, 2, 3].map((i) => mn + ((mx - mn) * i) / 3);
  return (
    <TallPlotBox
      height={durationPlotHeight('duration_bottleneck_heatmap', ys.length)}
    >
      <Plot
        data={
          [
            {
              type: 'heatmap',
              x: xs,
              y: ys,
              z,
              hovertext,
              hoverinfo: 'text',
              ...labels,
              colorscale: SCALE_DURATION,
              colorbar: {
                tickvals,
                ticktext: tickvals.map((v) => formatDuration(v)),
              },
            },
          ] as unknown as Data[]
        }
        layout={{
          ...BASE_LAYOUT,
          margin: { l: 240, r: 16, t: 16, b: 80 },
          xaxis: {
            title: { text: data.x_label },
            tickmode: 'array',
            tickvals: xs,
            ticktext: xs.map((s) => truncateLabel(s, 28)),
            tickangle: -45,
            automargin: true,
          },
          yaxis: {
            tickmode: 'array',
            tickvals: ys,
            ticktext: ys.map((s) => truncateLabel(s, 40)),
            autorange: 'reversed',
            automargin: true,
          },
        }}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </TallPlotBox>
  );
}

interface SojournRow {
  activity: string;
  work_seconds: number;
  wait_seconds: number;
  n: number;
}

/** Подписи сегментов stacked-бара: длительность сегмента («2ч 15м») внутри
 * него; нулевые сегменты без подписи. Не влезающий в узкий сегмент текст
 * скрывается через layout.uniformtext (см. SojournVsOwn). */
function segmentLabels(seconds: number[], show: boolean) {
  return show
    ? {
        text: seconds.map((s) => (s > 0 ? formatDuration(s) : '')),
        textposition: 'inside',
        insidetextanchor: 'middle',
        // Без поворота: в узком сегменте Plotly иначе ставит текст вертикально.
        textangle: 0,
        textfont: { size: LABEL_FONT_SIZE },
      }
    : {};
}

function SojournVsOwn({
  data,
  showLabels = false,
}: {
  data: { rows: SojournRow[] };
  showLabels?: boolean;
}) {
  if (!data.rows || data.rows.length === 0) {
    return <Empty description="Нет данных для построения" />;
  }
  const activities = data.rows.map((r) => r.activity);
  const workSec = data.rows.map((r) => r.work_seconds);
  const waitSec = data.rows.map((r) => r.wait_seconds);
  // Горизонтальная ориентация: операции по Y, длительность по X — при многих
  // операциях карточка растёт в высоту, имена не налезают.
  const work = {
    y: activities,
    x: workSec,
    name: 'Работа',
    type: 'bar',
    orientation: 'h',
    marker: { color: CHART.primary },
    customdata: workSec.map((s) => formatDuration(s)),
    hovertemplate: '%{y}<br>Работа: %{customdata}<extra></extra>',
    ...segmentLabels(workSec, showLabels),
  };
  const wait = {
    y: activities,
    x: waitSec,
    name: 'Ожидание',
    type: 'bar',
    orientation: 'h',
    marker: { color: CHART.secondary },
    customdata: waitSec.map((s) => formatDuration(s)),
    hovertemplate: '%{y}<br>Ожидание: %{customdata}<extra></extra>',
    ...segmentLabels(waitSec, showLabels),
  };
  const maxTotal = Math.max(
    1,
    ...data.rows.map((r) => r.work_seconds + r.wait_seconds),
  );
  const xTicks = durationTicks(maxTotal);
  return (
    <TallPlotBox height={durationPlotHeight('sojourn_vs_own', activities.length)}>
      <Plot
        data={[work, wait] as Data[]}
        layout={{
          ...BASE_LAYOUT,
          margin: { l: 200, r: 16, t: 16, b: 48 },
          barmode: 'stack',
          // Подпись, которой пришлось бы ужаться мельче 9px, не рисуем.
          ...(showLabels ? { uniformtext: { mode: 'hide' as const, minsize: 9 } } : {}),
          showlegend: true,
          legend: { orientation: 'h' },
          xaxis: {
            title: { text: 'Длительность' },
            tickmode: 'array',
            tickvals: xTicks.tickvals,
            ticktext: xTicks.ticktext,
          },
          // Полное имя — в hovertemplate, подпись слева обрезается.
          yaxis: {
            tickmode: 'array',
            tickvals: activities,
            ticktext: activities.map((n) => truncateLabel(n, 28)),
            automargin: true,
          },
        }}
        style={PLOT_STYLE}
        config={PLOT_CONFIG}
        useResizeHandler
      />
    </TallPlotBox>
  );
}

export function WidgetContent({
  type,
  data,
  showLabels = false,
  rowSize = 'normal',
  boxplot,
}: {
  type: string;
  data: Record<string, unknown>;
  /** Подписи значений на графиках (переключатель в шапке WidgetCard). */
  showLabels?: boolean;
  rowSize?: BoxRowSize;
  boxplot?: BoxplotSettings;
}) {
  switch (type) {
    case 'kpi_card': {
      const kpi = data as { formatted: string };
      return <div className="gpc-kpi" title={kpi.formatted}>{kpi.formatted}</div>;
    }
    case 'bar_chart':
      return <BarOrLine data={data as never} mode="bar" showLabels={showLabels} />;
    case 'line_chart':
      return <BarOrLine data={data as never} mode="line" showLabels={showLabels} />;
    case 'monthly_dynamics':
      return <MonthlyDynamics data={data as never} showLabels={showLabels} />;
    case 'operations_dynamics':
      return <OperationsDynamics data={data as never} showLabels={showLabels} />;
    case 'events_per_case_histogram':
      return <EventsPerCaseHistogram data={data as never} showLabels={showLabels} />;
    case 'case_flow_cumulative':
      return <CaseFlow data={data as never} showLabels={showLabels} />;
    case 'operations_summary_short':
      return <OperationsSummaryShort data={data as never} />;
    case 'heatmap':
      return <Heatmap data={data as never} showLabels={showLabels} />;
    case 'rework_table':
      return <ReworkTable data={data as never} />;
    case 'resource_analysis_table':
      return <ResourceTable data={data as never} />;
    case 'sla_compliance_table':
      return <SlaTable data={data as never} />;
    case 'top_paths_graph':
      return <TopPaths data={data as never} />;
    case 'operation_durations_boxplot':
      return <OperationDurationsBoxplot key={JSON.stringify(boxplot)} rowSize={rowSize} data={data as never} settings={boxplot} />;
    case 'case_duration_cdf':
      return <CaseDurationCdf data={data as never} showLabels={showLabels} />;
    case 'duration_bottleneck_heatmap':
      return <DurationBottleneckHeatmap data={data as never} showLabels={showLabels} />;
    case 'sojourn_vs_own':
      return <SojournVsOwn data={data as never} showLabels={showLabels} />;
    case 'process_graph': {
      const graph = data as { nodes: CytoscapeElement[]; edges: CytoscapeElement[] };
      return graph.nodes.length > 0 ? (
        <ProcessGraph nodes={graph.nodes} edges={graph.edges} height={360} />
      ) : (
        <Empty description="Недостаточно данных для графа" />
      );
    }
    default:
      return <Empty description={`Тип виджета «${type}» не поддерживается`} />;
  }
}
