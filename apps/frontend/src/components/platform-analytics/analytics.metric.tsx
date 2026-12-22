import { FC, useCallback } from 'react';
import clsx from 'clsx';
import dayjs from 'dayjs';
import i18next from 'i18next';
import { sortBy } from 'lodash';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

export interface AnalyticsBreakdownItem {
  label: string;
  values: Array<{ label: string; total: string | number }>;
}

// A metric as the analytics endpoints return it
export interface AnalyticsMetric {
  key?: string;
  label: string;
  data: Array<{ total: string | number; date: string }>;
  percentageChange?: number;
  average?: boolean;
  ratio?: boolean;
  notDaily?: boolean;
  aggregation?: 'sum' | 'average' | 'latest';
  breakdowns?: AnalyticsBreakdownItem[];
  total?: string;
  previous?: { total: string; from: string; to: string };
  curve?: Array<{ position: number; value: number }>;
  // the length of the video of the curve
  curveSeconds?: number;
}

// A number of a post as it was at one age
export interface KeptMetric {
  key?: string;
  label: string;
  value: number;
  average?: boolean;
  ratio?: boolean;
  curve?: Array<{ position: number; value: number }>;
  seconds?: number;
}

// The numbers looked at first, the rest follow as the platform sends them
const FIRST_METRICS = [
  'views',
  'plays',
  'thumbnail_click_rate',
  'average_view_percentage',
  'retention_30s',
  'likes',
  'reactions',
  'comments',
  'shares',
];

export const keptName = (metric: KeptMetric) => metric.key || metric.label;

// The columns of a table of kept numbers, a curve is no number
export const keptColumns = (
  metrics: KeptMetric[],
  columns: number,
  first = FIRST_METRICS
) =>
  sortBy(
    metrics.filter((metric) => !metric.curve),
    (metric) => first.indexOf(keptName(metric)) + 1 || first.length + 1
  ).slice(0, columns);

// metricHours of the server, its file needs reflect-metadata to load
const AGES = [6, 24, 72, 168, 672];

// 24 hours, 3 days
export const useAgeLabel = () => {
  const t = useT();
  return useCallback(
    (hours: number) =>
      hours < 72
        ? t('analytics_age_hours', '{{value}} hours', { value: hours })
        : t('analytics_age_days', '{{value}} days', { value: hours / 24 }),
    [t]
  );
};

// The age the posts are compared at
export const AgePicker: FC<{
  hours: number;
  onChange: (hours: number) => void;
}> = ({ hours, onChange }) => {
  const age = useAgeLabel();

  return (
    <div className="flex flex-wrap gap-[4px]">
      {AGES.map((option) => (
        <button
          type="button"
          key={option}
          aria-pressed={option === hours}
          onClick={() => onChange(option)}
          className={clsx(
            'px-[10px] py-[4px] rounded-[6px] text-[13px] hover:bg-boxHover',
            option === hours
              ? 'bg-boxHover text-newTextColor font-[600]'
              : 'text-textItemBlur'
          )}
        >
          {age(option)}
        </button>
      ))}
    </div>
  );
};

// Names in the user's language: a metric by its machine name, the name of a
// split or of its parts by the English text the provider sends
export const useAnalyticsLabel = () => {
  const t = useT();
  return useCallback(
    (text: string, key?: string) =>
      key
        ? t(`analytics_metric_${key}`, text)
        : t(
            `analytics_text_${String(text)
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '_')
              .replace(/^_+|_+$/g, '')}`,
            text
          ),
    [t]
  );
};

// A metric drawn along a video (audience retention) has no total to show
export const isCurve = (metric: Pick<AnalyticsMetric, 'curve'>) =>
  !!metric.curve?.length;

// A metric with a point per day can drive the chart, a period total can't
export const isSeries = (metric: AnalyticsMetric) =>
  (metric.data?.length || 0) > 1 && !metric.notDaily;

// The metric's value for the whole period. The service sends it as `total`,
// a response cached before it did gets the same rule here.
export const metricTotal = (metric: AnalyticsMetric): number => {
  if (metric.total !== undefined && metric.total !== '') {
    return Number(metric.total) || 0;
  }

  const values = (metric.data || [])
    .map((point) => Number(point.total))
    .filter((point) => Number.isFinite(point));
  if (!values.length) {
    return 0;
  }

  if (metric.aggregation === 'latest') {
    return values[values.length - 1];
  }

  const sum = values.reduce((all, point) => all + point, 0);
  return metric.average || metric.aggregation === 'average'
    ? sum / values.length
    : sum;
};

// 0.5 as 50%, %50 in Turkish
export const formatShare = (value: number, digits = 0) =>
  new Intl.NumberFormat(i18next.resolvedLanguage, {
    style: 'percent',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value || 0);

// A place in a video: 1:05, or a percentage when its length is not known
export const formatPosition = (position: number, seconds?: number) => {
  if (!seconds) {
    return formatShare(position);
  }
  const at = Math.round(position * seconds);
  return at >= 3600
    ? `${Math.floor(at / 3600)}:${String(Math.floor(at / 60) % 60).padStart(
        2,
        '0'
      )}:${String(at % 60).padStart(2, '0')}`
    : `${Math.floor(at / 60)}:${String(at % 60).padStart(2, '0')}`;
};

// 284K in tiles and lists, the exact value in titles and tooltips
export const formatMetric = (
  value: number,
  metric: Pick<AnalyticsMetric, 'average' | 'ratio'>,
  compact = true
) => {
  // a 0-1 ratio is shown as a percentage
  if (metric.ratio) {
    return formatShare(Number(value), 2);
  }
  if (metric.average) {
    return formatShare(Number(value) / 100, 2);
  }

  return new Intl.NumberFormat(
    i18next.resolvedLanguage,
    compact
      ? { notation: 'compact', maximumFractionDigits: 1 }
      : { maximumFractionDigits: 2 }
  ).format(value || 0);
};

// A day in the user's language and time zone
export const formatDate = (
  date: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }
) =>
  new Intl.DateTimeFormat(i18next.resolvedLanguage, {
    ...options,
    timeZone: getTimezone(),
  }).format(new Date(date));

// A point of a series is a whole day, a time zone would move it
export const formatDay = (
  date?: string,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
) => {
  const day = dayjs(date);
  return day.isValid()
    ? new Intl.DateTimeFormat(i18next.resolvedLanguage, options).format(
        day.toDate()
      )
    : '';
};

// The line under a tile's value: the change against the previous period
// when the platform gave one, otherwise what the value means
const TileContext: FC<{ metric: AnalyticsMetric; value: number }> = ({
  metric,
  value,
}) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const previous = metric.previous ? Number(metric.previous.total) : 0;

  if (metric.previous && previous) {
    const change = ((value - previous) / previous) * 100;
    return (
      <>
        <span
          className={clsx(
            'inline-flex items-center gap-[2px] px-[6px] rounded-[6px] font-[600] whitespace-nowrap shrink-0',
            change >= 0
              ? 'text-newIncrease bg-[#32d583]/10'
              : 'text-newDecrease bg-[#f97066]/10'
          )}
        >
          {change >= 0 ? '▲' : '▼'}{' '}
          {Math.abs(change) >= 1000
            ? `>${formatShare(9.99)}`
            : formatShare(Math.abs(change) / 100, 1)}
        </span>
        <span
          className="truncate"
          title={`${metric.previous.from} - ${metric.previous.to}`}
        >
          {t('analytics_vs_previous', 'vs. {{value}}', {
            value: formatMetric(previous, metric),
          })}
        </span>
      </>
    );
  }

  if (isSeries(metric)) {
    if (metric.aggregation === 'latest') {
      return <>{t('analytics_latest', 'Latest value')}</>;
    }
    if (metric.average) {
      return <>{t('analytics_average', 'Average')}</>;
    }
    if (metric.aggregation === 'average') {
      return <>{t('analytics_average_per_day', 'Average per day')}</>;
    }
    return (
      <>
        {t('analytics_per_day', '{{value}} per day', {
          value: formatMetric(value / metric.data.length, metric),
        })}
      </>
    );
  }

  // the biggest part of the first split, when the metric has one
  const parts = metric.breakdowns?.[0]?.values || [];
  const sum = parts.reduce((all, part) => all + (Number(part.total) || 0), 0);
  const biggest = [...parts].sort(
    (a, b) => (Number(b.total) || 0) - (Number(a.total) || 0)
  )[0];
  if (biggest && sum) {
    const share = formatShare((Number(biggest.total) || 0) / sum);
    return <>{`${label(biggest.label)} ${share}`}</>;
  }

  return null;
};

// One headline number. A metric with a point per day is a button that shows
// itself in the chart.
export const MetricTile: FC<{
  metric: AnalyticsMetric;
  selected?: boolean;
  onClick?: () => void;
  className?: string;
}> = ({ metric, selected, onClick, className: extraClassName }) => {
  const label = useAnalyticsLabel();
  const value = metricTotal(metric);
  const className = clsx(
    extraClassName,
    'relative flex flex-col gap-[6px] p-[16px] min-w-0 text-start bg-newTableHeader',
    onClick && 'cursor-pointer transition-colors hover:bg-boxHover',
    selected && 'bg-boxHover'
  );

  const content = (
    <>
      <div className="text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur truncate">
        {label(metric.label, metric.key)}
      </div>
      <div
        className="text-[26px] leading-[32px] font-[600] tabular-nums"
        title={formatMetric(value, metric, false)}
      >
        {formatMetric(value, metric)}
      </div>
      <div className="flex items-center gap-[6px] min-h-[18px] text-[12px] text-textItemBlur min-w-0">
        <TileContext metric={metric} value={value} />
      </div>
      {selected && (
        <div className="absolute start-0 end-0 bottom-0 h-[2px] bg-btnPrimary" />
      )}
    </>
  );

  return onClick ? (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
};
