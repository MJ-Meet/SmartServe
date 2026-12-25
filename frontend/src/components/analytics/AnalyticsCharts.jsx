import { useState } from 'react';

const CHART_PALETTE = ['#C85A32', '#2E6F40', '#D4A86A', '#3B82F6', '#7C3AED', '#57534E', '#DC2626'];

export function TrendLineChart({
  data = [],
  valueKey = 'totalOrderValue',
  labelKey = 'date',
  formatValue = (v) => String(v),
  ariaLabel = 'Trend chart',
  emptyText = 'No trend data for this period.',
}) {
  const [hoverIdx, setHoverIdx] = useState(null);

  if (!Array.isArray(data) || data.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center rounded-xl border border-dashed border-stone-200 bg-stone-50/50 text-xs text-ink-muted">
        {emptyText}
      </div>
    );
  }

  const values = data.map((d) => Number(d?.[valueKey] ?? 0));
  const maxVal = Math.max(...values, 1);
  const w = 640;
  const h = 210;
  const padL = 16;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const coords = data.map((d, i) => {
    const x = data.length === 1 ? padL + plotW / 2 : padL + (i / (data.length - 1)) * plotW;
    const y = padT + plotH - (values[i] / maxVal) * plotH;
    return { x, y, raw: d, val: values[i] };
  });

  const linePath = coords.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  const active = hoverIdx !== null ? coords[hoverIdx] : null;
  const labelStep = Math.max(1, Math.ceil(data.length / 6));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-ink-secondary">
        <span>Peak: <strong className="text-ink">{formatValue(Math.max(...values))}</strong></span>
        {active ? (
          <span className="rounded-lg bg-stone-100 px-2.5 py-0.5 font-medium text-ink">
            {active.raw[labelKey]}: <strong>{formatValue(active.val)}</strong>
          </span>
        ) : (
          <span className="text-ink-muted">Hover points for details</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-52 w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id="ssAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#C85A32" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#C85A32" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((frac) => {
          const y = padT + plotH * (1 - frac);
          return (
            <line
              key={frac}
              x1={padL}
              y1={y}
              x2={w - padR}
              y2={y}
              stroke="#E7E5E4"
              strokeDasharray="3 3"
            />
          );
        })}
        <path d={areaPath} fill="url(#ssAreaGrad)" />
        <path d={linePath} fill="none" stroke="#C85A32" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        {coords.map((p, idx) => (
          <g key={idx}>
            <circle
              cx={p.x}
              cy={p.y}
              r={hoverIdx === idx ? 5 : 3}
              fill={hoverIdx === idx ? '#18181B' : '#C85A32'}
              stroke="#FFFFFF"
              strokeWidth="1.5"
              className="cursor-pointer transition-all"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
            />
            {(idx % labelStep === 0 || idx === coords.length - 1) && (
              <text
                x={p.x}
                y={h - 6}
                textAnchor="middle"
                className="fill-stone-500 text-[10px]"
              >
                {String(p.raw[labelKey]).slice(-5)}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}

export function VerticalBarChart({
  data = [],
  valueKey = 'orderCount',
  labelKey = 'label',
  formatValue = (v) => String(v),
  ariaLabel = 'Bar chart',
  emptyText = 'No data available.',
}) {
  const [hoverIdx, setHoverIdx] = useState(null);

  if (!Array.isArray(data) || data.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-stone-200 bg-stone-50/50 text-xs text-ink-muted">
        {emptyText}
      </div>
    );
  }

  const values = data.map((d) => Number(d?.[valueKey] ?? 0));
  const maxVal = Math.max(...values, 1);
  const w = 640;
  const h = 190;
  const padL = 8;
  const padR = 8;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const barStep = plotW / data.length;
  const barW = Math.max(6, barStep * 0.65);

  const active = hoverIdx !== null ? data[hoverIdx] : null;
  const labelStep = data.length > 12 ? 2 : 1;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-ink-secondary">
        <span>Peak: <strong className="text-ink">{formatValue(Math.max(...values))}</strong></span>
        {active ? (
          <span className="rounded-lg bg-stone-100 px-2.5 py-0.5 font-medium text-ink">
            {active[labelKey]}: <strong>{formatValue(active[valueKey])}</strong>
          </span>
        ) : (
          <span className="text-ink-muted">Hover bars for exact values</span>
        )}
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-48 w-full" role="img" aria-label={ariaLabel}>
        {data.map((d, idx) => {
          const val = values[idx];
          const barH = Math.max(val > 0 ? 3 : 0, (val / maxVal) * plotH);
          const x = padL + idx * barStep + (barStep - barW) / 2;
          const y = padT + plotH - barH;
          return (
            <g
              key={idx}
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx="3"
                fill={hoverIdx === idx ? '#18181B' : '#C85A32'}
                opacity={val === 0 ? 0.2 : 0.9}
              />
              {idx % labelStep === 0 && (
                <text
                  x={x + barW / 2}
                  y={h - 6}
                  textAnchor="middle"
                  className="fill-stone-500 text-[10px]"
                >
                  {d[labelKey]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function DonutBreakdownChart({
  segments = [],
  formatValue = (v) => String(v),
  ariaLabel = 'Distribution chart',
  emptyText = 'No distribution data yet.',
}) {
  const valid = (Array.isArray(segments) ? segments : []).filter((s) => Number(s.value) > 0);
  const total = valid.reduce((sum, s) => sum + Number(s.value), 0);

  if (valid.length === 0 || total <= 0) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-dashed border-stone-200 bg-stone-50/50 text-xs text-ink-muted">
        {emptyText}
      </div>
    );
  }

  const r = 46;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <svg viewBox="0 0 120 120" className="h-32 w-32 shrink-0" role="img" aria-label={ariaLabel}>
        <circle cx="60" cy="60" r={r} fill="none" stroke="#F5F5F4" strokeWidth="16" />
        {valid.map((seg, idx) => {
          const frac = Number(seg.value) / total;
          const len = frac * circ;
          const dashOffset = -offset;
          offset += len;
          return (
            <circle
              key={seg.label}
              cx="60"
              cy="60"
              r={r}
              fill="none"
              stroke={CHART_PALETTE[idx % CHART_PALETTE.length]}
              strokeWidth="16"
              strokeDasharray={`${len} ${circ - len}`}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 60 60)"
            />
          );
        })}
        <text x="60" y="64" textAnchor="middle" className="fill-ink text-xs font-bold">
          {valid.length} {valid.length === 1 ? 'group' : 'groups'}
        </text>
      </svg>
      <ul className="w-full space-y-1.5 text-xs">
        {valid.map((seg, idx) => {
          const pct = Math.round((Number(seg.value) / total) * 1000) / 10;
          return (
            <li key={seg.label} className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 truncate text-ink">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }}
                />
                <span className="truncate capitalize">{seg.label}</span>
              </span>
              <span className="shrink-0 font-semibold text-ink">
                {formatValue(seg.value)} <span className="font-normal text-ink-muted">({pct}%)</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
