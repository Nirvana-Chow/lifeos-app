'use client';

// Adapted directly from imklayhu/xunji-log web/src/pages/Calendar.tsx (MIT),
// commit 267c02e96f7b18fcaf14d742f54253f55cb42dd8.
// Copyright (c) 2026 xunji-log contributors. Full original source/license: third-party/xunji-log/.
import {useEffect,useMemo,useRef,useState} from 'react';
import {Button} from '../../ui-review/ui/button';
import {TrainingHeatmap} from './chart';
import {adaptTrainingRecords,trainingCalendarCells,trainingCalendarRange,trainingDayRecordIds,trainingMetricLabels,type TrainingCalendarRecord,type TrainingMetric,type TrainingRow} from './adapter';
import {TrainingAnalyticsPanel} from '../training-analytics/panel';
import s from './calendar.module.css';

export type TrainingCalendarProps = {records:readonly TrainingCalendarRecord[];onOpenRecord:(id:string,trigger?:HTMLButtonElement)=>void};
const activityLabels = {strength:'力量训练',cardio:'有氧运动',other:'其他运动'};
const recordMetrics = (row:TrainingRow) => `${activityLabels[row.activity]} · ${row.durationMinutes === null ? '时长未知' : row.durationMinutes+' 分钟'} · ${row.distance === null ? '距离未知' : row.distance.value+' '+row.distance.unit}`;

export function TrainingCalendar({records,onOpenRecord}:TrainingCalendarProps) {
  const data = useMemo(() => adaptTrainingRecords(records),[records]);
  const [metric,setMetric] = useState<TrainingMetric>('sessions');
  const [range,setRange] = useState('recent');
  const [drill,setDrill] = useState<string|null>(null);
  const drillPanel = useRef<HTMLDivElement>(null);
  const drillTrigger = useRef<HTMLButtonElement>(null);

  const currentRange = range === 'recent' || data.years.includes(range) ? range : 'recent';
  const dateRange = useMemo(() => trainingCalendarRange(data,currentRange),[data,currentRange]);
  const days = useMemo(() => data.daily.filter(day => dateRange && day.date >= dateRange.start && day.date <= dateRange.end),[data,dateRange]);
  const availableMetrics = useMemo(() => (['sessions',...(days.some(day => day.duration_min !== null) ? ['duration_min'] : []),...(days.some(day => day.distances.km !== null && day.distances.km !== undefined) ? ['distance_km'] : []),...(days.some(day => day.distances.mi !== null && day.distances.mi !== undefined) ? ['distance_mi'] : [])] as TrainingMetric[]),[days]);
  const currentMetric = availableMetrics.includes(metric) ? metric : 'sessions';
  const cells = useMemo(() => trainingCalendarCells(days,currentMetric),[days,currentMetric]);
  const selectedDay = drill ? days.find(day => day.date === drill) : null;
  const selectedDate = selectedDay?.date;
  useEffect(() => {
    if (selectedDate) drillPanel.current?.focus();
  },[selectedDate]);

  function openDay(date:string, trigger:HTMLButtonElement) {
    const ids = trainingDayRecordIds(data,date);
    if (ids.length === 1) onOpenRecord(ids[0],trigger);
    else if (ids.length > 1) {
      drillTrigger.current = trigger;
      if (selectedDate === date) drillPanel.current?.focus();
      else setDrill(date);
    }
  }

  function closeDay() {
    setDrill(null);
    drillTrigger.current?.focus();
  }

  const metricLabel = trainingMetricLabels[currentMetric];
  const recent = useMemo(() => data.completed.filter(row => row.date === null || dateRange && row.date >= dateRange.start && row.date <= dateRange.end).toSorted((a,b) => (b.date ?? '').localeCompare(a.date ?? '') || a.id.localeCompare(b.id)).slice(0,30),[data,dateRange]);

  return <section className={s.root} aria-label="运动日历与记录">
    <header className={s.header}><h2>运动日历</h2>{data.years.length > 0 && <label>查看范围<select value={currentRange} onChange={event => {setRange(event.target.value);setDrill(null);}}><option value="recent">最近90天</option>{data.years.map(year => <option key={year} value={year}>{year} 年</option>)}</select></label>}</header>
    <p className={s.hint}>已读 {data.n_sessions} 条完成记录 · {data.n_days} 个有日期的运动日{data.undated.length ? ` · ${data.undated.length} 条完成记录日期未知` : ''}。</p>
    <p className={s.hint}>空白日期的实际活动未知。Apple 健康与训记自动同步未接入。</p>
    {!data.n_sessions ? <p className={s.empty}>暂无已读完成记录。</p> : <div className={s.panel}>
        <h3>最近已读运动</h3><p className={s.hint}>当前范围内最近 30 条完成记录。</p>
        <div className={s.tableWrap}><table className={s.table}><thead><tr><th scope="col">日期</th><th scope="col">运动与原始记录</th></tr></thead><tbody>{recent.map(row => <tr key={row.id}><td>{row.date ?? '日期未知'}</td><td><Button type="button" variant="link" className={s.recordButton} onClick={() => onOpenRecord(row.id)}>{row.title}</Button><p className={s.hint}>{recordMetrics(row)}</p></td></tr>)}</tbody></table></div>
        {!recent.length && <p className={s.empty}>当前范围内无已读完成记录。</p>}
    </div>}
    <section className={s.panel} aria-labelledby="training-plans-heading">
      <h3 id="training-plans-heading">运动计划</h3>
      {data.planned.length ? <div className={s.tableWrap}><table className={s.table}>
        <thead><tr><th scope="col">计划日期</th><th scope="col">计划与原始记录</th></tr></thead>
        <tbody>{data.planned.map(row => <tr key={row.id}>
          <td>{row.date ?? '日期未知'}</td>
          <td><Button type="button" variant="link" className={s.recordButton} onClick={() => onOpenRecord(row.id)}>{row.title}</Button><p className={s.hint}>{recordMetrics(row)}</p></td>
        </tr>)}</tbody>
      </table></div> : <p className={s.empty}>当前没有匹配的运动计划。</p>}
    </section>
    {data.n_sessions>0 && (dateRange ? <div className={s.panel}>
        <div className={s.metrics} aria-label="日历指标">{availableMetrics.map(m => <Button key={m} type="button" variant={currentMetric === m ? 'secondary' : 'ghost'} size="sm" aria-pressed={currentMetric === m} onClick={() => setMetric(m)}>{trainingMetricLabels[m]}</Button>)}</div>
        <h3>运动热力图 · {metricLabel}</h3>
        <p className={s.hint}>{dateRange.start} 至 {dateRange.end}{currentRange === 'recent' ? '（截至最新已读日期）' : ''}。</p>
        <TrainingHeatmap range={dateRange} cells={cells} metricLabel={metricLabel} expandedDate={selectedDate} onOpenDay={openDay}/>
        {selectedDay && <div ref={drillPanel} tabIndex={-1} className={s.dayRecords} role="group" aria-label={selectedDay.date+' 的运动记录'}><div className={s.header}><h3>{selectedDay.date} · {selectedDay.records.length} 条记录</h3><Button type="button" variant="ghost" size="sm" onClick={closeDay}>收起当日记录</Button></div>{selectedDay.records.map(row => <Button type="button" key={row.id} variant="outline" className={s.dayRecord} onClick={event => onOpenRecord(row.id,event.currentTarget)}><span>{row.title}</span><small>{recordMetrics(row)}</small></Button>)}</div>}
      </div> : <p className={s.empty}>已完成记录的日期尚未填写，补充日期后可查看日历。</p>)}
    <TrainingAnalyticsPanel />
  </section>;
}
