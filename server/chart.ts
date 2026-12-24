import { createElement as h, type ReactElement } from 'react';

/**
 * Charts in handoffs. An agent gives the numbers and the app draws them, on the
 * run's page and in the export alike. Nothing here may need Node or a browser.
 */

export const CHART_TYPES = ['bar', 'stacked_bar', 'line'] as const;
export interface ChartSpec {
  type: (typeof CHART_TYPES)[number];
  title: string;
  unit: string;
  x: string[];
  series: Array<{ name: string; values: Array<number | null> }>;
}

/** As many as there are colours that can be told apart. */
const MAX_SERIES = 8;
const MAX_POINTS = { bar: 40, stacked_bar: 40, line: 200 };

/** The chart, or what is wrong with it. */
export function readChart(source: string): ChartSpec | string {
  let raw: any;
  try { raw = JSON.parse(source); } catch { return 'it is not valid JSON'; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'it must be a JSON object';
  const type = raw.type as ChartSpec['type'];
  if (!CHART_TYPES.includes(type)) return `type must be ${CHART_TYPES.join(', ')}`;
  if (!Array.isArray(raw.x) || !raw.x.length || raw.x.length > MAX_POINTS[type]) return `x must list 1 to ${MAX_POINTS[type]} labels`;
  if (!Array.isArray(raw.series) || !raw.series.length || raw.series.length > MAX_SERIES) return `series must hold 1 to ${MAX_SERIES} entries`;
  const series: ChartSpec['series'] = [];
  for (const one of raw.series) {
    const values = one?.values;
    if (!Array.isArray(values) || values.length !== raw.x.length) return `each series needs as many values as x has labels (${raw.x.length})`;
    if (!values.every((value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value)))) return 'values must be numbers, or null where there is none';
    if (type === 'stacked_bar' && values.some((value: number | null) => value !== null && value < 0)) return 'a stacked_bar cannot hold negative values';
    series.push({ name: String(one.name ?? '').slice(0, 60), values });
  }
  if (series.length > 1 && series.some((one) => !one.name.trim())) return 'with more than one series each needs a name';
  return { type, title: String(raw.title ?? '').slice(0, 200), unit: String(raw.unit ?? '').slice(0, 20), x: raw.x.map((label: unknown) => String(label).slice(0, 80)), series };
}

const words = (value: number | null, unit: string) => (value === null ? 'no value' : `${value.toLocaleString('en-US', { maximumFractionDigits: 4 })}${unit ? (unit === '%' ? '%' : ` ${unit}`) : ''}`);

/** Round numbers from at or below `low` to at or above `high`. */
function ticksFor(low: number, high: number): number[] {
  const span = high - low || Math.abs(high) || 1;
  const rough = span / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((times) => times * power).find((candidate) => candidate >= rough)!;
  const first = Math.floor(low / step + 1e-9);
  const last = Math.max(first + 1, Math.ceil(high / step - 1e-9));
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}
const compact = (value: number) => (Math.abs(value) >= 10_000 ? value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }) : value.toLocaleString('en-US', { maximumFractionDigits: 6 }));

const color = (index: number) => `var(--chart-${index + 1})`;
const pct = (part: number) => `${Number((part * 100).toFixed(3))}%`;

/** What appears over a place in the chart: every value there. */
function tip(chart: ChartSpec, at: number): ReactElement {
  return h('span', { className: 'chart-tip', role: 'presentation' }, h('b', null, chart.x[at]), ...chart.series.map((one, index) => h('span', { key: index }, h('i', { style: { background: color(index) } }), one.name ? `${one.name}: ` : '', words(one.values[at] ?? null, chart.unit))));
}

function bars(chart: ChartSpec): ReactElement {
  const stacked = chart.type === 'stacked_bar';
  const all = stacked ? chart.x.map((_, at) => chart.series.reduce((sum, one) => sum + (one.values[at] ?? 0), 0)) : chart.series.flatMap((one) => one.values.filter((value) => value !== null));
  const low = Math.min(0, ...all);
  const span = (Math.max(0, ...all) - low) || 1;
  const zero = -low / span;
  return h('div', { className: 'chart-bars' }, chart.x.map((label, at) => h('div', { className: 'chart-row', key: at, tabIndex: 0 },
    h('span', { className: 'chart-label' }, label),
    h('span', { className: 'chart-track' }, stacked
      ? h('span', { className: 'chart-bar-line' },
        h('span', { className: 'chart-stack', style: { width: `calc((100% - 5.5rem) * ${all[at]! / span})` } }, chart.series.map((one, index) => (one.values[at] ? h('span', { key: index, style: { flexGrow: one.values[at]!, background: color(index) } }) : null))),
        h('span', { className: 'chart-value' }, words(all[at]!, chart.unit)))
      : chart.series.map((one, index) => {
        const value = one.values[at] ?? null;
        const share = Math.abs(value ?? 0) / span;
        const from = value !== null && value < 0 ? zero - share : zero;
        return h('span', { className: 'chart-bar-line', key: index },
          h('span', { className: value !== null && value < 0 ? 'chart-bar below' : 'chart-bar', style: { marginLeft: `calc((100% - 5.5rem) * ${from})`, width: `calc((100% - 5.5rem) * ${share})`, background: color(index) } }),
          h('span', { className: 'chart-value' }, words(value, chart.unit)));
      })),
    chart.series.length > 1 ? tip(chart, at) : null)));
}

function lines(chart: ChartSpec): ReactElement {
  const all = chart.series.flatMap((one) => one.values.filter((value) => value !== null));
  const [low, high] = all.length ? [Math.min(...all), Math.max(...all)] : [0, 1];
  // From zero, unless the values are so close together that nothing would be seen.
  const ticks = ticksFor(low > 0 && low / high < 0.7 ? 0 : low, high < 0 && high / low < 0.7 ? 0 : high);
  const [bottom, top] = [ticks[0]!, ticks.at(-1)!];
  const count = chart.x.length;
  const across = (at: number) => (count === 1 ? 0.5 : at / (count - 1));
  const up = (value: number) => (value - bottom) / (top - bottom);
  const every = Math.max(1, Math.ceil(count / 6));
  const path = (values: Array<number | null>) => values.map((value, at) => (value === null ? '' : `${at === 0 || values[at - 1] === null ? 'M' : 'L'}${(across(at) * 100).toFixed(3)} ${((1 - up(value)) * 100).toFixed(3)}`)).join('');
  return h('div', { className: 'chart-lines' },
    h('div', { className: 'chart-y' }, ticks.map((value) => h('span', { key: value, style: { bottom: pct(up(value)) } }, compact(value)))),
    h('div', { className: 'chart-plot' },
      ticks.map((value) => h('span', { className: value === 0 ? 'chart-grid zero' : 'chart-grid', key: value, style: { bottom: pct(up(value)) } })),
      h('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true }, chart.series.map((one, index) => h('path', { key: index, d: path(one.values), fill: 'none', style: { stroke: color(index) }, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke' }))),
      // With many points only those that no line reaches would be missed.
      chart.series.map((one, index) => one.values.map((value, at) => (value !== null && (count <= 24 || ((one.values[at - 1] ?? null) === null && (one.values[at + 1] ?? null) === null)) ? h('span', { className: 'chart-dot', key: `${index}.${at}`, style: { left: pct(across(at)), bottom: pct(up(value)), background: color(index) } }) : null))),
      chart.x.map((_, at) => h('span', { className: across(at) > 0.5 ? 'chart-hit right' : 'chart-hit', key: at, tabIndex: count <= 24 ? 0 : undefined, style: { left: pct(across(at)), width: pct(1 / count) } }, tip(chart, at)))),
    h('div', { className: 'chart-x' }, chart.x.map((label, at) => (at % every === 0 ? h('span', { key: at, className: at === 0 && count > 1 ? 'first' : at === count - 1 && count > 1 ? 'last' : undefined, style: { left: pct(across(at)) } }, label) : null))));
}

export function Chart({ chart }: { chart: ChartSpec }): ReactElement {
  return h('figure', { className: 'chart' },
    chart.title || chart.unit ? h('figcaption', null, chart.title ? h('strong', null, chart.title) : null, chart.unit ? h('span', null, `${chart.title ? ' · ' : ''}${chart.unit}`) : null) : null,
    chart.series.length > 1 ? h('div', { className: 'chart-legend' }, chart.series.map((one, index) => h('span', { key: index }, h('i', { style: { background: color(index) } }), one.name))) : null,
    chart.type === 'line' ? lines(chart) : bars(chart),
    h('details', { className: 'chart-table' }, h('summary', null, 'The numbers'), h('div', { className: 'scroll' }, h('table', { className: 'table small' },
      h('thead', null, h('tr', null, h('th', null), chart.series.map((one, index) => h('th', { key: index }, one.name || chart.unit || 'Value')))),
      h('tbody', null, chart.x.map((label, at) => h('tr', { key: at }, h('th', { scope: 'row' }, label), chart.series.map((one, index) => h('td', { key: index }, words(one.values[at] ?? null, chart.unit)))))))))
  );
}

/** Both pages that show charts have --field, --rule, --text and --muted. */
export const CHART_STYLE = `
:root{--chart-1:#257de0;--chart-2:#f47230;--chart-3:#00b894;--chart-4:#f2a600;--chart-5:#ee7fac;--chart-6:#008a17;--chart-7:#6a4ce2;--chart-8:#ec4647}
@media(prefers-color-scheme:dark){:root{--chart-1:#338ced;--chart-2:#e76624;--chart-3:#00a888;--chart-4:#d28e05;--chart-5:#e24d8b;--chart-6:#0aac23;--chart-7:#9887ef;--chart-8:#eb6263}}
.chart{margin:1.6rem 0;color:var(--text);font-size:.95rem;line-height:1.35}.chart figcaption{margin-bottom:.5rem}.chart figcaption span{color:var(--muted)}
.chart i{display:inline-block;width:.65rem;height:.65rem;border-radius:2px;margin-right:.4rem}
.chart-legend{display:flex;flex-wrap:wrap;gap:.2rem 1.1rem;margin-bottom:.6rem}
.chart-row{position:relative;display:grid;grid-template-columns:minmax(4rem,28%) minmax(0,1fr);gap:.8rem;align-items:center;padding:.3rem 0}
.chart-label{text-align:right;overflow-wrap:anywhere}.chart-track{display:grid;gap:2px}.chart-bar-line{display:flex;align-items:center;min-height:14px}
.chart-bar,.chart-stack{flex:none;height:14px;border-radius:0 4px 4px 0}.chart-bar.below{border-radius:4px 0 0 4px}
.chart-stack{display:flex;gap:2px;overflow:hidden}.chart-stack span{flex-basis:0;min-width:1px}.chart-value{padding-left:.45rem;white-space:nowrap;font-size:.88rem;line-height:1}
.chart-lines{display:grid;grid-template-columns:auto minmax(0,1fr);margin-top:.9rem}.chart-y{position:relative;min-width:3.4rem;color:var(--muted);font-size:.86rem}
.chart-y span{position:absolute;right:.6rem;transform:translateY(50%)}.chart-plot{position:relative;height:15rem;margin-right:.8rem}.chart-plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.chart-grid{position:absolute;left:0;right:0;height:1px;background:var(--rule)}.chart-grid.zero{background:var(--muted)}
.chart-dot{position:absolute;width:8px;height:8px;border-radius:50%;box-shadow:0 0 0 2px var(--field);transform:translate(-50%,50%)}
.chart-hit{position:absolute;top:0;bottom:0;transform:translateX(-50%)}.chart-hit:hover::before,.chart-hit:focus::before{content:"";position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--muted)}
.chart-x{grid-column:2;position:relative;height:1.6rem;margin-right:.8rem;color:var(--muted);font-size:.86rem}.chart-x span{position:absolute;top:.35rem;transform:translateX(-50%);white-space:nowrap;max-width:7rem;overflow:hidden;text-overflow:ellipsis}.chart-x .first{transform:none}.chart-x .last{transform:translateX(-100%)}
.chart-tip{display:none;position:absolute;z-index:3;padding:.45rem .7rem;background:var(--field);border:1px solid var(--rule);box-shadow:0 2px 10px #0003;white-space:nowrap;pointer-events:none}.chart-tip b,.chart-tip span{display:block}
.chart-row .chart-tip{left:30%;top:100%}.chart-hit .chart-tip{left:calc(50% + 10px);top:0}.chart-hit.right .chart-tip{left:auto;right:calc(50% + 10px)}
.chart-row:hover .chart-tip,.chart-row:focus .chart-tip,.chart-hit:hover .chart-tip,.chart-hit:focus .chart-tip{display:block}
.chart-table{margin-top:.5rem;font-size:.9rem}.chart-table summary{color:var(--muted)}@media print{.chart i,.chart-bar,.chart-stack span,.chart-dot{print-color-adjust:exact}}
`;
