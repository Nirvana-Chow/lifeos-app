'use client';

import {CartesianGrid, Scatter, ScatterChart, Tooltip, XAxis, YAxis} from 'recharts';
import {ChartContainer} from '../ui-review/reui/chart';
import {circumferenceSites} from './domain';
import type {HealthTrend} from './projection';
import {healthMetricLabels} from './presentation';
import s from './health.module.css';

const day = 86_400_000;
const chartColors = { metric: 'var(--primary)' };

function formatDate(value: number) {
  return new Date(value).toISOString().slice(0, 10);
}

function formatCircumferenceTick(value: number) {
  const label = String(value);
  return label.length <= 10 ? label : value.toExponential(4);
}

function UnitChart({unit,points,title,circumference}:{unit:string;points:HealthTrend['series'][number]['points'];title:string;circumference:boolean}) {
  const data = points.map(point => ({...point, timestamp: Date.parse(point.date + 'T00:00:00Z')}));
  const dates = [...new Set(data.map(point => point.timestamp))].sort((left, right) => left - right);
  const ticks = dates.length <= 3 ? dates : [dates[0], dates[Math.floor(dates.length / 2)], dates.at(-1)!];
  return <section>
    <h3>{title} · {unit}</h3>
    <ChartContainer colors={chartColors} className={s.chart} role="img"
      aria-label={`${title}，${unit}，${points.length} 条有日期的记录`}>
      <ScatterChart accessibilityLayer={false} margin={{top:16,right:18,bottom:8,left:0}}>
        <CartesianGrid vertical={false} stroke="var(--border)"/>
        <XAxis type="number" name="日期" dataKey="timestamp"
          ticks={ticks} domain={[dates[0] - day / 2, dates.at(-1)! + day / 2]}
          tickFormatter={formatDate} minTickGap={12} tick={{fill:'var(--muted-foreground)',fontSize:12}}/>
        <YAxis type="number" name={title} dataKey="value" unit={unit}
          domain={['auto','auto']} width={circumference ? 104 : 64}
          tickFormatter={circumference ? formatCircumferenceTick : undefined} tick={{fill:'var(--muted-foreground)',fontSize:12}}/>
        <Tooltip
          contentStyle={{background:'var(--card)',borderColor:'var(--border)',borderRadius:'var(--lo-radius-surface)'}}
          itemStyle={{color:'var(--foreground)'}}
          formatter={(value, name) => name === '日期' ? formatDate(Number(value)) : value}
        />
        <Scatter name={title} data={data} fill="var(--color-metric)" isAnimationActive={false}/>
      </ScatterChart>
    </ChartContainer>
    <details><summary>数据明细（{points.length} 条）</summary><div className={s.trendTable}><table><caption>{title}（{unit}）</caption><thead><tr><th scope="col">日期</th><th scope="col">原始数值</th><th scope="col">修订</th></tr></thead><tbody>{points.map(point => <tr key={point.id}><td>{point.date}</td><td>{point.value} {unit}</td><td>{point.revision}</td></tr>)}</tbody></table></div></details>
  </section>;
}

export function HealthTrendView({trend,emptyMessage}:{trend:HealthTrend;emptyMessage?:string}) {
  const title = healthMetricLabels[trend.metric];
  const circumference = circumferenceSites.some(site => site === trend.metric);
  return <section aria-label="健康趋势" className={s.trend}>
    <p className={s.hint}>仅显示当前已读记录，按原单位分图。每点对应一条有日期的记录，不补零、不连接缺失值。{trend.undated} 条日期未知，{trend.missing} 条指标未知，{trend.plannedExcluded} 条训练计划已排除。</p>
    {trend.series.length ? trend.series.map(series => <UnitChart key={series.unit} {...series} title={title} circumference={circumference}/>) : <p>{emptyMessage??('当前筛选没有可绘制的'+title+'记录。')}</p>}
  </section>;
}
