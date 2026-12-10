import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Segmented,
  Select,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
} from 'antd';
import dayjs from 'dayjs';
import { useRef, useState } from 'react';

import {
  getStudySummary,
  getStudyTasks,
  type RequestStats,
  type StudyDates,
  type StudyFilters,
  type StudyPeriod,
} from '@/api/requestStudy';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Plot } from '@/components/Plot';
import {
  DurationBreakdown,
  type DurationGroupSelection,
} from '@/features/widgets/DurationBreakdownChart';
import {
  DURATION_BREAKDOWN_TITLE,
  type DurationBreakdownData,
} from '@/features/widgets/durationBreakdown';

const duration = (seconds: number | null) => {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const rounded = Math.round(Math.abs(seconds));
  return (seconds < 0 ? '−' : '') + Math.floor(rounded / 60) + ' мин ' + (rounded % 60) + ' с';
};
const percent = (value: number | null) =>
  value != null && Number.isFinite(value)
    ? value.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%'
    : '—';
const measures = [
  {
    title: 'Задач',
    dataIndex: 'count',
    sorter: (a: RequestStats, b: RequestStats) => a.count - b.count,
  },
  {
    title: 'Среднее',
    dataIndex: 'mean',
    render: duration,
    sorter: (a: RequestStats, b: RequestStats) => (a.mean ?? 0) - (b.mean ?? 0),
  },
  { title: 'Медиана', dataIndex: 'median', render: duration },
  { title: 'P90', dataIndex: 'p90', render: duration },
  { title: 'В SLA', dataIndex: 'sla', render: percent },
  { title: 'Просрочено', dataIndex: 'late' },
  {
    title: 'Вне окна',
    dataIndex: 'outside',
    render: (n: number, row: RequestStats) => percent((100 * n) / row.count),
  },
];
const EMPTY_BREAKDOWN: DurationBreakdownData = {
  is_request: true,
  events: [],
  departments: [],
  employees: [],
};

export function RequestStudy({
  projectId,
  vdId,
  config,
  initialPeriod,
  initialDates,
}: {
  projectId: number;
  vdId: number;
  config: Record<string, unknown>;
  initialPeriod: StudyPeriod;
  initialDates?: StudyDates;
}) {
  const [department, setDepartment] = useState<string>();
  const [employee, setEmployee] = useState<string>();
  const [process, setProcess] = useState<string>();
  const [period, setPeriod] = useState<StudyPeriod>(initialPeriod);
  const [dates, setDates] = useState<StudyDates | undefined>(initialDates);
  const [cell, setCell] = useState<StudyDates>();
  const [weekly, setWeekly] = useState(false);
  const [weighted, setWeighted] = useState(false);
  const [selectedTasks, setSelectedTasks] = useState<DurationGroupSelection>();
  const chart = useRef<HTMLDivElement>(null);
  const combined = weighted && !process;
  const filters: StudyFilters = {
    period,
    date_from: dates?.[0],
    date_to: dates?.[1],
    process,
    department,
    employee,
    cell_from: cell?.[0],
    cell_to: cell?.[1],
  };
  const summary = useQuery({
    queryKey: ['request-study', projectId, vdId, filters, weekly, combined],
    queryFn: ({ signal }) =>
      getStudySummary(projectId, vdId, { ...filters, weekly, weighted: combined }, signal),
    enabled: period !== 'custom' || dates !== undefined,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
  const data = summary.data;
  const shownDates = period === 'latest_week' ? (data?.period ?? initialDates) : dates;
  const chooseDepartment = (value?: string) => {
    setDepartment(value);
    setEmployee(undefined);
    setCell(undefined);
    setSelectedTasks(undefined);
  };
  const showTasks = (group: DurationGroupSelection) => {
    setSelectedTasks(group);
    chart.current?.scrollIntoView({ block: 'start' });
  };
  const detailsFilter = filters;
  const detailScope = ['request-study', projectId, vdId, detailsFilter];
  const stats = data?.stats;
  const comparison = data?.comparison ?? [];
  const staff = data?.staff ?? [];
  const periods = [...new Set(data?.heatmap.map((row) => row.day))].sort();
  const depts = [...new Set(data?.heatmap.map((row) => row.department))].sort((a, b) =>
    a.localeCompare(b, 'ru')
  );
  const heat = new Map(
    data?.heatmap.map((row) => [JSON.stringify([row.department, row.day]), row])
  );
  const cells = depts.map((dept) => periods.map((day) => heat.get(JSON.stringify([dept, day]))));
  const filterSelect = (
    label: string,
    values: string[],
    selected: string | undefined,
    change: (s?: string) => void
  ) => (
    <Select
      aria-label={label}
      placeholder={label}
      style={{ minWidth: 175 }}
      allowClear
      showSearch
      value={selected}
      onChange={change}
      options={[...new Set(values)].sort().map((value) => ({ value, label: value }))}
    />
  );
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <h2>Обработка обращений</h2>
      <div>
        {config.timezone === 'Europe/Samara' ? 'Самара · МСК+1' : String(config.timezone)} ·
        09:00–18:00 · рабочие дни РФ
      </div>
      <Space wrap>
        <Select<StudyPeriod>
          aria-label="Период исследования"
          value={period}
          onChange={(value) => {
            if (value === 'custom' && shownDates) setDates(shownDates);
            else setDates(undefined);
            setPeriod(value);
            setCell(undefined);
            setSelectedTasks(undefined);
          }}
          options={[
            { label: 'Последние 7 дней', value: 'latest_week' },
            { label: 'Выбрать даты', value: 'custom' },
            { label: 'Вся история', value: 'all' },
          ]}
        />
        {period !== 'all' && (
          <DatePicker.RangePicker
            placeholder={['Созданы с', 'По дату']}
            value={shownDates ? [dayjs(shownDates[0]), dayjs(shownDates[1])] : null}
            onChange={(_, range) => {
              setPeriod(range[0] && range[1] ? 'custom' : 'latest_week');
              setDates(range[0] && range[1] ? range : undefined);
              setCell(undefined);
              setSelectedTasks(undefined);
            }}
          />
        )}
        {filterSelect('Вид процесса', data?.options.processes ?? [], process, (v) => {
          setProcess(v);
          chooseDepartment();
        })}
        {filterSelect(
          'Подразделение',
          data?.options.departments ?? [],
          department,
          chooseDepartment
        )}
        {filterSelect('Регистратор', data?.options.employees ?? [], employee, (v) => {
          setEmployee(v);
          setCell(undefined);
          setSelectedTasks(undefined);
        })}
        <Button
          onClick={() => {
            setPeriod('latest_week');
            setDates(undefined);
            setProcess(undefined);
            chooseDepartment();
            setWeighted(false);
          }}
        >
          Сбросить
        </Button>
      </Space>
      {summary.isFetching && <Spin size="small" />}
      {summary.isError && (
        <Alert
          type="error"
          message="Не удалось загрузить исследование"
          action={<Button onClick={() => summary.refetch()}>Повторить</Button>}
        />
      )}
      {data && stats && (
        <>
          <Space wrap size="large">
            <Statistic groupSeparator=" " title="Задачи" value={stats.count} />
            <Statistic groupSeparator=" " title="Обращения" value={stats.requests} />
            <Statistic title="Средний рабочий срок" value={duration(stats.mean)} />
            <Statistic title="90% выполнены за" value={duration(stats.p90)} />
            <Statistic title="В срок" value={percent(stats.sla)} />
          </Space>
          <div>
            Просрочено: {stats.late} · Вне рабочего окна: {stats.outside} · Отказы в исходной
            выгрузке: {Number(config.refused ?? 0)}
          </div>
          <div ref={chart} style={{ scrollMarginTop: 72 }}>
            <Card title={DURATION_BREAKDOWN_TITLE}>
              <ErrorBoundary
                fallback={
                  <Alert type="error" message="Не удалось отобразить диаграмму длительности." />
                }
              >
                <DurationBreakdown
                  data={EMPTY_BREAKDOWN}
                  showActivityFilter={false}
                  remote={{
                    scope: detailScope,
                    groups: data.durations,
                    selected: selectedTasks,
                    onSelect: setSelectedTasks,
                    loadPage: (group, order, page, signal) =>
                      getStudyTasks(projectId, vdId, detailsFilter, group, order, page, signal),
                  }}
                />
              </ErrorBoundary>
            </Card>
          </div>
          <Card title="Сроки по подразделениям">
            <Space>
              <Switch
                checked={combined}
                disabled={!!process}
                onChange={setWeighted}
                aria-label="Одинаковый состав задач"
              />{' '}
              Сравнить при одинаковом составе задач
            </Space>
            <Table
              size="small"
              scroll={{ x: 'max-content' }}
              rowKey={(r) => JSON.stringify([r.department, r.kind])}
              dataSource={comparison}
              columns={[
                {
                  title: 'Подразделение',
                  dataIndex: 'department',
                  render: (s: string) => (
                    <Button
                      type="link"
                      onClick={() => {
                        chooseDepartment(s);
                        showTasks({ dimension: 'department', name: s });
                      }}
                    >
                      {s}
                    </Button>
                  ),
                },
                { title: 'Вид процесса', dataIndex: 'kind' },
                ...measures,
                ...(combined
                  ? [
                      {
                        title: 'При едином составе',
                        dataIndex: 'adjusted',
                        render: (v: number | null) =>
                          v != null && Number.isFinite(v) ? duration(v) : 'Недостаточно данных',
                      },
                    ]
                  : []),
                { title: 'По всем подразделениям', dataIndex: 'reference', render: duration },
                { title: 'Отклонение', dataIndex: 'delta', render: duration },
              ]}
            />
          </Card>
          <Card
            title="Поступление задач"
            extra={
              <Segmented
                options={['Дни', 'Недели']}
                value={weekly ? 'Недели' : 'Дни'}
                onChange={(v) => {
                  setWeekly(v === 'Недели');
                  setCell(undefined);
                  setSelectedTasks(undefined);
                }}
              />
            }
          >
            {stats.count ? (
              <Plot
                style={{ width: '100%' }}
                useResizeHandler
                data={[
                  {
                    type: 'heatmap',
                    x: periods,
                    y: depts,
                    z: cells.map((line) => line.map((s) => s?.count ?? 0)),
                    text: cells.map((line) =>
                      line.map(
                        (s) =>
                          'Среднее: ' +
                          duration(s?.mean ?? null) +
                          ' · Просрочено: ' +
                          (s?.late ?? 0)
                      )
                    ) as unknown as string[],
                    hovertemplate: '%{y}<br>%{x}: %{z} задач<br>%{text}<extra></extra>',
                    colorscale: 'Blues',
                  },
                ]}
                layout={{
                  height: Math.max(280, depts.length * 22 + 95),
                  margin: { t: 10, l: 12, r: 30, b: 50 },
                  yaxis: { automargin: true, type: 'category' },
                  xaxis: { type: 'category' },
                }}
                onClick={(e) => {
                  const point = e.points[0];
                  if (!point) return;
                  const day = String(point.x);
                  chooseDepartment(String(point.y));
                  setCell([day, weekly ? dayjs(day).add(6, 'day').format('YYYY-MM-DD') : day]);
                  showTasks({ dimension: 'department', name: String(point.y) });
                }}
              />
            ) : (
              <Empty />
            )}
          </Card>
          <Card
            title="Нагрузка и сроки сотрудников"
            extra={
              cell && (
                <Button
                  onClick={() => {
                    setCell(undefined);
                    setSelectedTasks(undefined);
                  }}
                >
                  {cell.join(' — ')} ×
                </Button>
              )
            }
          >
            {!!staff.length && (
              <Plot
                style={{ width: '100%' }}
                useResizeHandler
                data={[
                  {
                    type: 'scattergl',
                    mode: 'markers',
                    x: staff.map((r) => r.count),
                    y: staff.map((r) => (r.mean == null ? null : r.mean / 60)),
                    text: staff.map((r) => r.employee),
                    hovertemplate: '%{text}<br>%{x} задач · %{y:.2f} мин<extra></extra>',
                  },
                ]}
                layout={{
                  height: 290,
                  margin: { t: 12, l: 68, r: 22, b: 50 },
                  xaxis: { title: { text: 'Задач за период' } },
                  yaxis: { title: { text: 'Среднее, мин' } },
                }}
                onClick={(e) => {
                  const r = staff[e.points[0]?.pointIndex];
                  if (r) {
                    setDepartment(r.department);
                    setEmployee(r.employee);
                    showTasks({ dimension: 'employee', name: r.employee });
                  }
                }}
              />
            )}
            <Table
              size="small"
              scroll={{ x: 'max-content' }}
              rowKey={(r) => JSON.stringify([r.department, r.employee])}
              dataSource={staff}
              columns={[
                {
                  title: 'Регистратор',
                  dataIndex: 'employee',
                  render: (value: string, row) => (
                    <Button
                      type="link"
                      onClick={() => {
                        setDepartment(row.department);
                        setEmployee(value);
                        showTasks({ dimension: 'employee', name: value });
                      }}
                    >
                      {value}
                    </Button>
                  ),
                },
                { title: 'Подразделение', dataIndex: 'department' },
                ...measures,
              ]}
            />
          </Card>
        </>
      )}
    </Space>
  );
}
