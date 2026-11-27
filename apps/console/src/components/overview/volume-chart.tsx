'use client';
// story: T1-01 · screen: T01 "Daily volume sent, last 30 days" (docs/mockups/screens/T01-overview.png)
// One series, so no legend: the title names it. Marks per the dataviz spec: 2px line, ~10% area wash,
// 1px recessive gridlines, clean compact ticks. Crosshair + tooltip on hover AND keyboard (arrow
// keys), and a table view so no value depends on hovering. Amounts stay bigint; they become numbers
// only to place pixels, never for arithmetic on money.
import { formatMoney, formatMoneyCompact, type Money } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Card, CardDescription, CardHeader, CardTitle } from '@nexus/ui';
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';

export interface VolumePoint {
  date: string; // YYYY-MM-DD
  volume: Money;
}

const W = 640;
const H = 250;
const PAD = { top: 12, right: 12, bottom: 28, left: 52 };
const TICKS = 4;

/** Smallest "nice" step (1, 2, 2.5, 5 × 10^n) whose TICKS multiples cover the maximum. */
export function niceStep(max: number, ticks = TICKS): number {
  if (max <= 0) return 1;
  const raw = max / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? 10 * magnitude;
  // Minor units are whole numbers, so a tick step is too (2.5 can only occur below 10).
  return Math.ceil(step);
}

function shortDate(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}

export function VolumeChart({ points }: { points: readonly VolumePoint[] }) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);

  const geometry = useMemo(() => {
    // Pixel positions only: minor units as numbers are exact up to 2^53 (≈ £90 trillion a day).
    const values = points.map((p) => Number(p.volume.minor));
    const step = niceStep(Math.max(0, ...values));
    const yMax = step * TICKS;
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const x = (i: number) =>
      PAD.left + (points.length <= 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
    const y = (v: number) => PAD.top + innerH - (v / yMax) * innerH;
    const line = values
      .map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join(' ');
    const area = values.length
      ? `${line} L${x(values.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`
      : '';
    const ticks = Array.from({ length: TICKS + 1 }, (_, k) => ({
      value: step * k,
      y: y(step * k),
    }));
    const xLabels = points.length
      ? [0, 7, 14, 21, points.length - 1].filter((i) => i < points.length)
      : [];
    return { values, x, y, line, area, ticks, xLabels, innerW };
  }, [points]);

  const currency = points[0]?.volume.currency ?? 'GBP';
  const activePoint = active === null ? undefined : points[active];

  function nearestIndex(event: PointerEvent<SVGSVGElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    const svgX = ((event.clientX - rect.left) / rect.width) * W;
    const fraction = (svgX - PAD.left) / geometry.innerW;
    return Math.min(points.length - 1, Math.max(0, Math.round(fraction * (points.length - 1))));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (points.length === 0) return;
    const last = points.length - 1;
    const keys: Record<string, number> = {
      ArrowLeft: Math.max(0, (active ?? last) - 1),
      ArrowRight: Math.min(last, (active ?? -1) + 1),
      Home: 0,
      End: last,
    };
    if (event.key === 'Escape') {
      setActive(null);
      return;
    }
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  }

  const summary = t('console.chart.summary', {
    days: String(points.length),
    first: points[0] ? shortDate(points[0].date) : '',
    last: points.at(-1) ? shortDate(points.at(-1)?.date ?? '') : '',
  });

  return (
    <Card aria-labelledby={`${id}-title`}>
      <CardHeader className="mb-2 flex-col gap-0">
        <CardTitle id={`${id}-title`} className="text-base">
          {t('console.chart.title')}
        </CardTitle>
        <CardDescription>{t('console.chart.subtitle')}</CardDescription>
      </CardHeader>

      <div
        className="relative focus-visible:rounded-md"
        role="group"
        tabIndex={0}
        aria-label={summary}
        aria-describedby={`${id}-hint`}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
      >
        <p id={`${id}-hint`} className="sr-only">
          {t('console.chart.keyboardHint')}
        </p>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full touch-none select-none"
          aria-hidden="true"
          onPointerMove={(e) => setActive(nearestIndex(e))}
          onPointerLeave={() => setActive(null)}
        >
          {geometry.ticks.map((tick) => (
            <g key={tick.value}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={tick.y}
                y2={tick.y}
                stroke="var(--border)"
                strokeWidth={1}
              />
              <text
                x={PAD.left - 8}
                y={tick.y}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={11}
                fill="var(--muted-foreground)"
              >
                {formatMoneyCompact({ minor: BigInt(tick.value), currency })}
              </text>
            </g>
          ))}
          {geometry.xLabels.map((i) => (
            <text
              key={i}
              x={geometry.x(i)}
              y={H - 8}
              textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
              fontSize={11}
              fill="var(--muted-foreground)"
            >
              {points[i] ? shortDate(points[i].date) : ''}
            </text>
          ))}
          <path d={geometry.area} fill="var(--primary)" fillOpacity={0.1} />
          <path
            d={geometry.line}
            fill="none"
            stroke="var(--primary)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {active !== null && geometry.values[active] !== undefined ? (
            <g>
              <line
                x1={geometry.x(active)}
                x2={geometry.x(active)}
                y1={PAD.top}
                y2={H - PAD.bottom}
                stroke="var(--muted-foreground)"
                strokeWidth={1}
              />
              <circle
                cx={geometry.x(active)}
                cy={geometry.y(geometry.values[active])}
                r={4}
                fill="var(--primary)"
                stroke="var(--card)"
                strokeWidth={2}
              />
            </g>
          ) : null}
        </svg>

        {activePoint && active !== null ? (
          <div
            role="status"
            className="bg-foreground text-background pointer-events-none absolute top-0 rounded-lg px-2.5 py-1.5 text-xs shadow-md"
            style={{
              left: `${(geometry.x(active) / W) * 100}%`,
              transform: `translateX(${active > points.length / 2 ? '-105%' : '5%'})`,
            }}
          >
            <span className="block text-[13px] font-semibold tabular-nums">
              {formatMoney(activePoint.volume)}
            </span>
            <span className="opacity-80">{shortDate(activePoint.date)}</span>
          </div>
        ) : null}
      </div>

      <details className="mt-2 text-[13px]">
        <summary className="text-primary w-fit cursor-pointer font-semibold">
          {t('console.chart.showTable')}
        </summary>
        <div className="mt-2 max-h-60 overflow-auto rounded-md border">
          <table className="w-full text-[13px]">
            <caption className="sr-only">{t('console.chart.title')}</caption>
            <thead>
              <tr>
                <th scope="col" className="bg-muted/40 px-3 py-1.5 text-left font-semibold">
                  {t('console.chart.date')}
                </th>
                <th scope="col" className="bg-muted/40 px-3 py-1.5 text-right font-semibold">
                  {t('console.chart.volume')}
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.date} className="border-t">
                  <td className="px-3 py-1.5">{shortDate(p.date)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatMoney(p.volume)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}
