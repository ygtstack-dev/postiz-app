'use client';

import { FC, useEffect, useMemo, useRef } from 'react';
import DrawChart, { ScriptableContext } from 'chart.js/auto';
import useCookie from 'react-use-cookie';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  AnalyticsMetric,
  formatDay,
  formatMetric,
  formatPosition,
  useAnalyticsLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

// the fill under a line fades over the chart area, known once it is laid out
const fadeFill = (context: ScriptableContext<'line'>) => {
  const { ctx, chartArea } = context.chart;
  if (!chartArea) {
    return 'transparent';
  }
  const gradient = ctx.createLinearGradient(
    0,
    chartArea.top,
    0,
    chartArea.bottom
  );
  gradient.addColorStop(0, 'rgba(97, 43, 211, 0.15)');
  gradient.addColorStop(1, 'rgba(97, 43, 211, 0)');
  return gradient;
};

// The one large chart of the analytics page: the selected metric day by day,
// with its axes, its average and its peak
export const AnalyticsChart: FC<{
  metric: AnalyticsMetric;
  className?: string;
}> = ({ metric, className }) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const [mode] = useCookie('mode', 'dark');
  const ref = useRef<HTMLCanvasElement>(null);

  const points = useMemo(
    () =>
      (metric.data || []).map((point) => ({
        date: point.date,
        value: Number(point.total) || 0,
      })),
    [metric]
  );

  const average = useMemo(
    () =>
      points.length
        ? points.reduce((all, point) => all + point.value, 0) / points.length
        : 0,
    [points]
  );

  const peak = useMemo(
    () =>
      points.reduce(
        (best, point) => (!best || point.value > best.value ? point : best),
        undefined as undefined | { date: string; value: number }
      ),
    [points]
  );

  useEffect(() => {
    if (!ref.current) {
      return;
    }

    const dark = mode === 'dark';
    const text = dark ? '#999999' : '#777b7f';
    const grid = dark ? '#2b2b2b' : '#e7e9eb';

    const chart = new DrawChart(ref.current, {
      type: 'line',
      data: {
        labels: points.map((point) => point.date),
        datasets: [
          {
            label: label(metric.label, metric.key),
            data: points.map((point) => point.value),
            borderColor: '#612bd3',
            borderWidth: 2,
            backgroundColor: fadeFill,
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            pointHoverBackgroundColor: '#612bd3',
            pointHoverBorderColor: dark ? '#1e1d1d' : '#ffffff',
            pointHoverBorderWidth: 2,
          },
          {
            label: t('analytics_average', 'Average'),
            data: points.map(() => average),
            borderColor: text,
            borderWidth: 1,
            borderDash: [4, 4],
            pointRadius: 0,
            pointHoverRadius: 0,
            fill: false,
          },
        ],
      },
      options: {
        maintainAspectRatio: false,
        responsive: true,
        animation: false,
        interaction: {
          mode: 'index',
          intersect: false,
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: text,
              maxTicksLimit: 7,
              maxRotation: 0,
              callback(value) {
                return formatDay(points[Number(value)]?.date);
              },
            },
          },
          y: {
            beginAtZero: true,
            grid: { color: grid },
            border: { display: false },
            ticks: {
              color: text,
              maxTicksLimit: 5,
              callback(value) {
                return formatMetric(Number(value), metric);
              },
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: dark ? '#1e1d1d' : '#ffffff',
            titleColor: dark ? '#ffffff' : '#000000',
            bodyColor: dark ? '#9c9c9c' : '#777b7f',
            borderColor: grid,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            displayColors: false,
            callbacks: {
              title(items) {
                return formatDay(points[items[0]?.dataIndex]?.date, {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                });
              },
              label(item) {
                return `${item.dataset.label}: ${formatMetric(
                  Number(item.raw),
                  metric,
                  false
                )}`;
              },
            },
          },
        },
      },
    });

    return () => chart.destroy();
  }, [points, average, metric, mode, label]);

  return (
    <div className="flex flex-col gap-[12px]">
      <div className="flex items-center justify-between gap-[12px] text-[13px]">
        <div className="font-[600] text-[15px]">
          {label(metric.label, metric.key)}
        </div>
        {peak && (
          <div className="text-textItemBlur">
            {t('analytics_peak', 'Peak {{value}} on {{date}}', {
              value: formatMetric(peak.value, metric),
              date: formatDay(peak.date),
            })}
          </div>
        )}
      </div>
      <div className={className || 'h-[320px] mobile:h-[220px]'}>
        <canvas ref={ref} />
      </div>
    </div>
  );
};

// A metric along a video (audience retention): its values from the start of
// the video to its end, next to those of another curve when one is given
export const CurveChart: FC<{
  metric: AnalyticsMetric;
  compare?: { label: string; curve: AnalyticsMetric['curve'] };
  className?: string;
}> = ({ metric, compare, className }) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const [mode] = useCookie('mode', 'dark');
  const ref = useRef<HTMLCanvasElement>(null);

  const points = useMemo(
    () =>
      (metric.curve || [])
        .map((point) => ({
          position: Number(point.position) || 0,
          value: Number(point.value) || 0,
        }))
        .sort((a, b) => a.position - b.position),
    [metric]
  );

  useEffect(() => {
    if (!ref.current) {
      return;
    }

    const dark = mode === 'dark';
    const text = dark ? '#999999' : '#777b7f';
    const grid = dark ? '#2b2b2b' : '#e7e9eb';

    const chart = new DrawChart(ref.current, {
      type: 'line',
      data: {
        labels: points.map((point) =>
          formatPosition(point.position, metric.curveSeconds)
        ),
        datasets: [
          {
            label: label(metric.label, metric.key),
            data: points.map((point) => point.value),
            borderColor: '#612bd3',
            borderWidth: 2,
            backgroundColor: fadeFill,
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            pointHoverBackgroundColor: '#612bd3',
            pointHoverBorderColor: dark ? '#1e1d1d' : '#ffffff',
            pointHoverBorderWidth: 2,
          },
          ...(compare
            ? [
                {
                  label: compare.label,
                  data: points.map(
                    (point) =>
                      compare.curve?.find((p) => p.position === point.position)
                        ?.value ?? null
                  ),
                  borderColor: text,
                  borderWidth: 2,
                  borderDash: [6, 4],
                  tension: 0.3,
                  pointRadius: 0,
                  pointHoverRadius: 4,
                  pointHoverBackgroundColor: text,
                },
              ]
            : []),
        ],
      },
      options: {
        maintainAspectRatio: false,
        responsive: true,
        animation: false,
        interaction: {
          mode: 'index',
          intersect: false,
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { color: text, maxTicksLimit: 6, maxRotation: 0 },
          },
          y: {
            beginAtZero: true,
            grid: { color: grid },
            border: { display: false },
            ticks: {
              color: text,
              maxTicksLimit: 5,
              callback(value) {
                return formatMetric(Number(value), metric);
              },
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: dark ? '#1e1d1d' : '#ffffff',
            titleColor: dark ? '#ffffff' : '#000000',
            bodyColor: dark ? '#9c9c9c' : '#777b7f',
            borderColor: grid,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            displayColors: false,
            callbacks: {
              title(items) {
                return t('analytics_curve_position', 'At {{value}}', {
                  value: items[0]?.label,
                });
              },
              label(item) {
                return `${item.dataset.label}: ${formatMetric(
                  Number(item.raw),
                  metric,
                  false
                )}`;
              },
            },
          },
        },
      },
    });

    return () => chart.destroy();
  }, [points, metric, compare, mode, label, t]);

  const end = points[points.length - 1];

  return (
    <div className="flex flex-col gap-[12px]">
      <div className="flex items-center justify-between gap-[12px] text-[13px]">
        <div className="font-[600] text-[15px]">
          {label(metric.label, metric.key)}
        </div>
        {end && (
          <div className="text-textItemBlur">
            {t('analytics_curve_end', '{{value}} at the end', {
              value: formatMetric(end.value, metric),
            })}
          </div>
        )}
      </div>
      <div className={className || 'h-[220px]'}>
        <canvas ref={ref} />
      </div>
      {compare && (
        <div className="flex flex-wrap gap-x-[16px] gap-y-[4px] text-[12px] text-textItemBlur">
          <div className="flex items-center gap-[6px]">
            <span className="w-[16px] border-t-[2px] border-[#612bd3]" />
            {label(metric.label, metric.key)}
          </div>
          <div className="flex items-center gap-[6px]">
            <span className="w-[16px] border-t-[2px] border-dashed border-textItemBlur" />
            {compare.label}
          </div>
        </div>
      )}
    </div>
  );
};
