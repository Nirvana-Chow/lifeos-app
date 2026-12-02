'use client';

import {useMemo,type CSSProperties} from 'react';
import type {trainingCalendarCells} from './adapter';
import s from './calendar.module.css';

type Cell = ReturnType<typeof trainingCalendarCells>[number];
type DateRange = {start:string;end:string};
type Week = {month?:number;days:{date:string;weekday:number}[]};
const weekdays = ['一','二','三','四','五','六','日'];

function calendarWeeks({start,end}:DateRange):Week[] {
  const weeks:Week[] = [];
  const last = Date.parse(end+'T00:00:00Z');
  for (const day = new Date(start+'T00:00:00Z'); day.getTime() <= last; day.setUTCDate(day.getUTCDate()+1)) {
    const weekday = (day.getUTCDay()+6)%7;
    if (weekday === 0 || weeks.length === 0) weeks.push({days:[]});
    const week = weeks[weeks.length-1];
    if (day.getUTCDate() === 1 || weeks.length === 1 && week.days.length === 0) {
      week.month = day.getUTCMonth()+1;
    }
    week.days.push({date:day.toISOString().slice(0,10),weekday});
  }
  return weeks;
}

export function TrainingHeatmap({range,cells,metricLabel,expandedDate,onOpenDay}:{
  range:DateRange;
  cells:readonly Cell[];
  metricLabel:string;
  expandedDate?:string;
  onOpenDay:(date:string,trigger:HTMLButtonElement)=>void;
}) {
  const weeks = useMemo(() => calendarWeeks(range),[range]);
  const byDate = new Map(cells.map(cell => [cell.date,cell]));
  const max = Math.max(1,...cells.map(cell => cell.value ?? 0));

  return <div className={s.heatmap}>
    <div className={s.heatmapScroll} role="group" aria-label="已读运动日历热力图" tabIndex={0}>
      <div className={s.heatmapGrid} style={{'--weeks':weeks.length} as CSSProperties}>
        <div className={s.weekdays} aria-hidden="true">
          {weekdays.map(day => <span key={day}>{day}</span>)}
        </div>
        {weeks.map(week => <div className={s.week} key={week.days[0].date}>
          {week.month !== undefined && <span className={s.month} aria-hidden="true">{week.month}月</span>}
          {week.days.map(({date,weekday}) => {
            const cell = byDate.get(date);
            if (!cell) return <span key={date} className={s.heatmapDay} aria-hidden="true" data-date={date}
              data-activity="unrecorded" style={{'--weekday':weekday} as CSSProperties}/>;
            const label = `${date}，${metricLabel} ${cell.value ?? '未知'}`;
            const color = cell.value === null ? undefined : `${100*cell.value/max}%`;
            return <button key={date} type="button" className={s.heatmapDay} data-date={date}
              data-activity={cell.value === null ? 'unknown' : 'recorded'}
              style={{'--weekday':weekday,'--heatmap-intensity':color} as CSSProperties}
              aria-label={label} aria-expanded={cell.titles.length > 1 ? expandedDate === date : undefined}
              title={[label,...cell.titles].join('\n')} onClick={event => onOpenDay(date,event.currentTarget)}/>;
          })}
        </div>)}
      </div>
    </div>
    <ul className={s.heatmapLegend} role="list" aria-label="热力图图例">
      <li><span aria-hidden="true" data-activity="recorded"/>较少</li>
      <li><span aria-hidden="true" data-activity="recorded" className={s.maxIntensity}/>较多</li>
      <li><span aria-hidden="true" data-activity="unknown"/>指标未知</li>
      <li><span aria-hidden="true" data-activity="unrecorded"/>无已读记录</li>
    </ul>
  </div>;
}
