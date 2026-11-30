import { useQuery } from '@tanstack/react-query';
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
import { useState } from 'react';

import { apiClient } from '@/api/client';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Plot } from '@/components/Plot';
import { DurationBreakdown } from '@/features/widgets/DurationBreakdownChart';
import { durationData, DURATION_BREAKDOWN_TITLE, type DurationEvent } from '@/features/widgets/durationBreakdown';
import { average, group, metrics, standardized, withTaskDuration, type Task } from './requestMetrics';

const duration = (seconds: number) => {
  if (!Number.isFinite(seconds)) return '—';
  const rounded = Math.round(Math.abs(seconds));
  return (seconds < 0 ? '−' : '') + Math.floor(rounded / 60) + ' мин ' + (rounded % 60) + ' с';
};
const percent = (value: number) =>
  Number.isFinite(value) ? value.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%' : '—';
const measures = [
  { title: 'Задач', dataIndex: 'count', sorter: (a: Summary, b: Summary) => a.count - b.count },
  {
    title: 'Среднее',
    dataIndex: 'mean',
    render: duration,
    sorter: (a: Summary, b: Summary) => a.mean - b.mean,
  },
  { title: 'Медиана', dataIndex: 'median', render: duration },
  { title: 'P90', dataIndex: 'p90', render: duration },
  { title: 'В SLA', dataIndex: 'sla', render: percent },
  { title: 'Просрочено', dataIndex: 'late' },
  {
    title: 'Вне окна',
    dataIndex: 'outside',
    render: (n: number, row: Summary) => percent((100 * n) / row.count),
  },
];
type Summary = ReturnType<typeof metrics>;
type Dates = [string, string] | undefined;
function monday(day: string) {
  const date = dayjs(day);
  return date.subtract((date.day() + 6) % 7, 'day').format('YYYY-MM-DD');
}

export function RequestStudy({
  projectId,
  vdId,
  config,
}: {
  projectId: number;
  vdId: number;
  config: Record<string, unknown>;
}) {
  const query = useQuery({
    queryKey: ['request-study', projectId, vdId],
    queryFn: async () =>
      (
        await apiClient.get<(Task & Partial<DurationEvent>)[]>(
          `/projects/${projectId}/virtual-datasets/${vdId}/analytics/request-study`
        )
      ).data.map(withTaskDuration),
  });
  const [department, setDepartment] = useState<string>();
  const [employee, setEmployee] = useState<string>();
  const [process, setProcess] = useState<string>();
  const [dates, setDates] = useState<Dates>();
  const [cell, setCell] = useState<Dates>();
  const [weekly, setWeekly] = useState(false);
  const [weighted, setWeighted] = useState(false);
  if (query.isLoading) return <Spin />;
  if (!query.data)
    return (
      <Alert
        type="error"
        message="Не удалось загрузить исследование"
        action={<Button onClick={() => query.refetch()}>Повторить</Button>}
      />
    );
  const all = query.data;
  const base = all.filter(
    (r) =>
      (!dates || (r.day >= dates[0] && r.day <= dates[1])) && (!process || r.process === process)
  );
  const scoped = base.filter((r) => !department || r.department === department);
  const rows = scoped.filter((r) => !employee || r.employee === employee);
  const stats = metrics(rows);
  const population = group(all, (r) => r.process);
  const benchmarks = group(base, (r) => r.process);
  const combined = weighted && !process;
  const chooseDepartment = (value?: string) => {
    setDepartment(value);
    setEmployee(undefined);
    setCell(undefined);
  };
  const comparison = [...group(rows, (r) => r.department)].flatMap(([dept, tasks]) =>
    [...(combined ? new Map([['Все виды', tasks]]) : group(tasks, (r) => r.process))].map(
      ([kind, subset]) => {
        const mean = average(subset);
        const reference = combined
          ? standardized(base, population)
          : average(benchmarks.get(kind) ?? []);
        const adjusted = combined ? standardized(subset, population) : mean;
        return { dept, kind, reference, adjusted, delta: adjusted - reference, ...metrics(subset) };
      }
    )
  );
  const detail = rows.filter((r) => !cell || (r.day >= cell[0] && r.day <= cell[1]));
  const staff = [...group(detail, (r) => JSON.stringify([r.department, r.employee]))].map(
    ([key, tasks]) => ({
      key,
      employee: tasks[0].employee,
      dept: tasks[0].department,
      ...metrics(tasks),
    })
  );
  const bucket = (r: Task) => (weekly ? monday(r.day) : r.day);
  const periods = [...new Set(rows.map(bucket))].sort();
  const depts = [...group(rows, (r) => r.department)].sort(([a], [b]) => a.localeCompare(b));
  const cells = depts.map(([, tasks]) => {
    const byDay = group(tasks, bucket);
    return periods.map((day) => metrics(byDay.get(day) ?? []));
  });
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
        <DatePicker.RangePicker
          placeholder={['Созданы с', 'По дату']}
          value={dates ? [dayjs(dates[0]), dayjs(dates[1])] : null}
          onChange={(_, s) => {
            setDates(s[0] && s[1] ? s : undefined);
            setCell(undefined);
          }}
        />
        {filterSelect('Вид процесса', [...population.keys()], process, (v) => {
          setProcess(v);
          chooseDepartment();
        })}
        {filterSelect(
          'Подразделение',
          base.map((r) => r.department),
          department,
          chooseDepartment
        )}
        {filterSelect(
          'Регистратор',
          scoped.map((r) => r.employee),
          employee,
          (v) => {
            setEmployee(v);
            setCell(undefined);
          }
        )}
        <Button
          onClick={() => {
            setDates(undefined);
            setProcess(undefined);
            chooseDepartment();
            setWeighted(false);
          }}
        >
          Сбросить
        </Button>
      </Space>
      <Space wrap size="large">
        <Statistic groupSeparator=" " title="Задачи" value={stats.count} />
        <Statistic groupSeparator=" " title="Обращения" value={new Set(rows.map((r) => r.request)).size} />
        <Statistic title="Средний рабочий срок" value={duration(stats.mean)} />
        <Statistic title="90% выполнены за" value={duration(stats.p90)} />
        <Statistic title="В срок" value={percent(stats.sla)} />
      </Space>
      <div>
        Просрочено: {stats.late} · Вне рабочего окна: {stats.outside} · Отказы в исходной выгрузке:{' '}
        {Number(config.refused ?? 0)}
      </div>
      <Card title={DURATION_BREAKDOWN_TITLE}>
        <ErrorBoundary fallback={<Alert type="error" message="Не удалось отобразить диаграмму длительности." />}>
          <DurationBreakdown data={durationData(all, true)} events={rows} showActivityFilter={false} />
        </ErrorBoundary>
      </Card>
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
          rowKey={(r) => JSON.stringify([r.dept, r.kind])}
          dataSource={comparison}
          columns={[
            {
              title: 'Подразделение',
              dataIndex: 'dept',
              render: (s: string) => (
                <Button type="link" onClick={() => chooseDepartment(s)}>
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
                    render: (v: number) =>
                      Number.isFinite(v) ? duration(v) : 'Недостаточно данных',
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
            }}
          />
        }
      >
        {rows.length ? (
          <Plot
            style={{ width: '100%' }}
            useResizeHandler
            data={[
              {
                type: 'heatmap',
                x: periods,
                y: depts.map(([d]) => d),
                z: cells.map((line) => line.map((s) => s.count)),
                text: cells.map((line) =>
                  line.map((s) => 'Среднее: ' + duration(s.mean) + ' · Просрочено: ' + s.late)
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
            }}
          />
        ) : (
          <Empty />
        )}
      </Card>
      <Card
        title="Нагрузка и сроки сотрудников"
        extra={cell && <Button onClick={() => setCell(undefined)}>{cell.join(' — ')} ×</Button>}
      >
        {!!staff.length && (
          <Plot
            style={{ width: '100%' }}
            useResizeHandler
            data={[
              {
                type: 'scatter',
                mode: 'markers',
                x: staff.map((r) => r.count),
                y: staff.map((r) => r.mean / 60),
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
                setDepartment(r.dept);
                setEmployee(r.employee);
              }
            }}
          />
        )}
        <Table
          size="small"
          scroll={{ x: 'max-content' }}
          rowKey="key"
          dataSource={staff}
          columns={[
            { title: 'Регистратор', dataIndex: 'employee' },
            { title: 'Подразделение', dataIndex: 'dept' },
            ...measures,
          ]}
        />
      </Card>
    </Space>
  );
}
