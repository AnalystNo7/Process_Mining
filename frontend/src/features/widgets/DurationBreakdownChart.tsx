import { skipToken, useQuery } from '@tanstack/react-query';
import { Alert, Button, Empty, Pagination, Segmented, Select, Space, Spin, Tooltip } from 'antd';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { formatDuration } from '@/lib/format';

import {
  summarizeDurations,
  sortDurationGroups,
  type DurationBreakdownData,
  type DurationDimension,
  type DurationEvent,
  type DurationGroup,
  type DurationOrder,
} from './durationBreakdown';
import './durationBreakdown.css';

interface Column {
  name: string;
  seconds: number | null;
  description: () => ReactNode;
  count?: number;
  open?: () => void;
}

const COLUMN_WIDTH = 116;
const PLOT_HEIGHT = 174;

function durationLabel(seconds: number) {
  if (seconds === 0) return '0 с';
  return seconds < 1 ? '< 1 с' : formatDuration(seconds);
}

function ScrollableColumns({
  columns,
  startAt,
  onScrollPosition,
  axisLabel,
  countLabel,
}: {
  columns: Column[];
  startAt: number;
  onScrollPosition?: (left: number) => void;
  axisLabel: string;
  countLabel: string;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ left: startAt, width: 0 });
  const hasColumns = columns.length > 0;
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    element.scrollLeft = startAt;
    const measure = () => setViewport({ left: element.scrollLeft, width: element.clientWidth });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [startAt, hasColumns]);

  const max = useMemo(
    () => columns.reduce((highest, column) => Math.max(highest, column.seconds ?? 0), 4),
    [columns]
  );
  const visibleStart = Math.max(
    0,
    Math.min(columns.length - 1, Math.floor(viewport.left / COLUMN_WIDTH))
  );
  const visibleEnd = Math.min(
    columns.length,
    Math.max(visibleStart + 1, Math.ceil((viewport.left + viewport.width) / COLUMN_WIDTH))
  );
  const start = Math.max(0, visibleStart - 1);

  if (!hasColumns) return <Empty description="Нет данных" />;
  return (
    <div className="duration-breakdown-chart">
      <div className="duration-breakdown-axis-title">{axisLabel}</div>
      <div className="duration-breakdown-plot">
        <div className="duration-breakdown-scale" aria-hidden="true">
          {[1, 0.75, 0.5, 0.25, 0].map((tick) => (
            <span key={tick} style={{ top: (1 - tick) * PLOT_HEIGHT }}>
              {durationLabel(tick * max)}
            </span>
          ))}
        </div>
        <div
          ref={scroll}
          className="duration-breakdown-scroll"
          tabIndex={0}
          role="region"
          aria-label="Диаграмма с горизонтальной прокруткой"
          onScroll={(event) => {
            const { scrollLeft, clientWidth } = event.currentTarget;
            setViewport({ left: scrollLeft, width: clientWidth });
            onScrollPosition?.(scrollLeft);
          }}
        >
          <div
            className="duration-breakdown-track"
            style={{ width: columns.length * COLUMN_WIDTH }}
          >
            {columns.slice(start, visibleEnd + 1).map((column, offset) => {
              const noData = column.seconds == null;
              const text = noData ? 'Нет задач' : durationLabel(column.seconds ?? 0);
              return (
                <Tooltip
                  key={start + offset}
                  title={column.description()}
                  trigger={['hover', 'focus']}
                >
                  <button
                    type="button"
                    className="duration-breakdown-column"
                    style={{ left: (start + offset) * COLUMN_WIDTH, width: COLUMN_WIDTH }}
                    onClick={column.open}
                    aria-label={`${column.name} · ${text}${column.count != null ? ` · ${column.count}` : ''}`}
                  >
                    <span
                      className="duration-breakdown-column-plot"
                      style={{ height: PLOT_HEIGHT }}
                    >
                      <span
                        className="duration-breakdown-bar"
                        data-empty={noData}
                        style={{
                          height: noData
                            ? 0
                            : Math.max(2, ((column.seconds ?? 0) / max) * PLOT_HEIGHT),
                        }}
                      />
                    </span>
                    <span className="duration-breakdown-value">{text}</span>
                    <span className="duration-breakdown-name">{column.name}</span>
                    {column.count != null && (
                      <span className="duration-breakdown-count">
                        {countLabel} · {column.count}
                      </span>
                    )}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      </div>
      <div className="duration-breakdown-range" aria-live="off">
        Видны {visibleStart + 1}–{visibleEnd} из {columns.length}
      </div>
    </div>
  );
}

function localDate(iso: string | null) {
  return iso?.slice(0, 19).replace('T', ' ') ?? '—';
}

export interface DurationGroupSelection {
  dimension: DurationDimension;
  name: string | null;
}

export interface DurationDetailsPage {
  items: DurationEvent[];
  page: number;
  page_size: number;
  total: number;
}

interface RemoteDurations {
  scope: readonly unknown[];
  groups: Record<DurationDimension, DurationGroup[]>;
  selected?: DurationGroupSelection;
  onSelect: (group?: DurationGroupSelection) => void;
  loadPage: (group: DurationGroupSelection, order: DurationOrder, page: number, signal: AbortSignal) => Promise<DurationDetailsPage>;
}

export function DurationBreakdown({
  data,
  events = data.events,
  showActivityFilter = true,
  remote,
}: {
  data: DurationBreakdownData;
  events?: DurationBreakdownData['events'];
  showActivityFilter?: boolean;
  remote?: RemoteDurations;
}) {
  const [grouping, setDimension] = useState<DurationDimension>('department');
  const [mode, setMode] = useState<'working_seconds' | 'calendar_seconds'>(
    data.is_request ? 'working_seconds' : 'calendar_seconds'
  );
  const [activity, setActivity] = useState<string>();
  const [localSelection, setLocalSelection] = useState<DurationGroupSelection>();
  const selected = remote ? remote.selected : localSelection;
  const setSelected = remote?.onSelect ?? setLocalSelection;
  const dimension = selected?.dimension ?? grouping;
  const [summaryOrder, setSummaryOrder] = useState<DurationOrder>('desc');
  const [detailOrder, setDetailOrder] = useState<DurationOrder>('desc');
  const detailKey = JSON.stringify([remote?.scope, selected, detailOrder]);
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const page = paging.key === detailKey ? paging.page : 1;
  const remoteDetails = useQuery({
    queryKey: ['duration-details', remote?.scope, selected, detailOrder, page],
    queryFn: remote && selected
      ? ({ signal }) => remote.loadPage(selected, detailOrder, page, signal)
      : skipToken,
    staleTime: 30_000,
  });
  const overviewLeft = useRef(0);
  const overviewStart = useRef(0);
  const activities = useMemo(
    () =>
      [...new Set(events.map((event) => event.activity))].sort((a, b) => a.localeCompare(b, 'ru')),
    [events]
  );
  const chosenActivity = activity && activities.includes(activity) ? activity : undefined;
  const filtered = useMemo(
    () => (chosenActivity ? events.filter((event) => event.activity === chosenActivity) : events),
    [events, chosenActivity]
  );
  const names = dimension === 'department' ? data.departments : data.employees;
  const localDetails = useMemo(
    () =>
      selected
        ? filtered
            .flatMap((event) => {
              const seconds = event[mode];
              return (event[dimension] || null) === selected.name && seconds !== null
                ? [{ event, seconds }]
                : [];
            })
            .sort((a, b) =>
              detailOrder === 'desc' ? b.seconds - a.seconds : a.seconds - b.seconds
            )
        : [],
    [selected, filtered, dimension, detailOrder, mode]
  );
  const details = remote
    ? (remoteDetails.data?.items ?? []).map((event) => ({ event, seconds: event.working_seconds }))
    : localDetails;
  const remoteGroups = remote?.groups[dimension];
  const summary = useMemo(() => {
    if (selected) return [];
    return remoteGroups ? sortDurationGroups(remoteGroups, summaryOrder)
      : summarizeDurations(filtered, names, dimension, mode, summaryOrder);
  }, [selected, remoteGroups, filtered, names, dimension, mode, summaryOrder]);
  const label = mode === 'working_seconds' ? 'Рабочее время' : 'Календарное время';
  const itemName = data.is_request ? 'Задачи' : 'Операции';
  const columns: Column[] = selected
    ? details.map(({ event, seconds }) => ({
        name: event.task_id ?? `${event.case_id} · ${event.activity}`,
        seconds,
        description: () => (
          <>
            <div>{event.task_id ? `Задача № ${event.task_id}` : event.activity}</div>
            <div>
              {data.is_request ? 'Обращение' : 'Экземпляр'} {event.case_id}
            </div>
            {event.task_id && <div>{event.activity}</div>}
            <div>
              {event.department ?? 'Подразделение не указано'} ·{' '}
              {event.employee ?? 'Сотрудник не указан'}
            </div>
            {(event.started_at || event.finished_at) && (
              <div>
                {localDate(event.started_at)} — {localDate(event.finished_at)}
              </div>
            )}
            <strong>{durationLabel(seconds)}</strong>
          </>
        ),
      }))
    : summary.map(
        ({ name, count, seconds }) => ({
          name: name ?? 'Не указано',
          seconds,
          count: count ? count : undefined,
          description: () =>
            seconds == null ? (
              `${name ?? 'Не указано'} · Нет задач`
            ) : (
              <>
                <div>{name ?? 'Не указано'}</div>
                <div>Среднее {durationLabel(seconds)}</div>
                <div>
                  {itemName} · {count}
                </div>
              </>
            ),
          open: () => {
            if (!count) return;
            setDetailOrder('desc');
            setSelected({ dimension, name });
          },
        })
      );

  const resetPosition = () => {
    overviewLeft.current = 0;
    overviewStart.current = 0;
  };

  return (
    <div className="duration-breakdown">
      <Space wrap size="small">
        <Segmented
          aria-label="Группировка"
          options={[
            { label: 'Подразделения', value: 'department' },
            { label: 'Сотрудники', value: 'employee' },
          ]}
          value={dimension}
          onChange={(value) => {
            resetPosition();
            setSelected(undefined);
            setDimension(value === 'employee' ? 'employee' : 'department');
          }}
        />
        {!data.is_request && (
          <Segmented
            aria-label="Тип длительности"
            options={[
              { label: 'Календарное', value: 'calendar_seconds' },
              { label: 'Рабочее', value: 'working_seconds' },
            ]}
            value={mode}
            onChange={(value) => {
              resetPosition();
              setMode(value === 'working_seconds' ? 'working_seconds' : 'calendar_seconds');
            }}
          />
        )}
        {showActivityFilter && (
          <Select
            aria-label={data.is_request ? 'Вид процесса' : 'Операция'}
            placeholder={data.is_request ? 'Все виды процесса' : 'Все операции'}
            value={chosenActivity}
            onChange={(value) => {
              resetPosition();
              setActivity(value);
            }}
            options={activities.map((value) => ({ value, label: value }))}
            style={{ minWidth: 180, maxWidth: 300 }}
            allowClear
            showSearch
          />
        )}
        <Select
          aria-label="Сортировка по длительности"
          value={selected ? detailOrder : summaryOrder}
          onChange={(value) => {
            if (selected) setDetailOrder(value);
            else {
              resetPosition();
              setSummaryOrder(value);
            }
          }}
          options={[
            { value: 'desc', label: 'Сначала долгие' },
            { value: 'asc', label: 'Сначала короткие' },
          ]}
        />
      </Space>
      {selected && (
        <Space wrap>
          <Button
            type="link"
            onClick={() => {
              overviewStart.current = overviewLeft.current;
              setSelected(undefined);
            }}
          >
            ← К сравнению
          </Button>
          <strong>
            {selected.name ?? 'Не указано'} · {itemName.toLowerCase()} {remote ? remoteDetails.data?.total ?? '…' : details.length}
          </strong>
        </Space>
      )}
      {selected && remote && remoteDetails.isLoading ? <Spin /> :
       selected && remote && remoteDetails.isError ? <Alert type="error" message="Не удалось загрузить задачи" /> :
      <ScrollableColumns
        key={JSON.stringify([
          dimension,
          mode,
          chosenActivity,
          selected,
          selected ? detailOrder : summaryOrder,
          page,
        ])}
        columns={columns}
        countLabel={itemName}
        startAt={selected ? 0 : overviewStart.current}
        onScrollPosition={
          selected
            ? undefined
            : (left) => {
                overviewLeft.current = left;
              }
        }
        axisLabel={selected ? label : `Среднее · ${label.toLowerCase()}`}
      />}
      {selected && remoteDetails.data && remoteDetails.data.total > remoteDetails.data.page_size && (
        <Pagination
          aria-label="Страницы задач"
          current={page}
          pageSize={remoteDetails.data.page_size}
          total={remoteDetails.data.total}
          showSizeChanger={false}
          onChange={(next) => setPaging({ key: detailKey, page: next })}
        />
      )}
    </div>
  );
}
