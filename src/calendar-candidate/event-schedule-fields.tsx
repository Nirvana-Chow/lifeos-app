import type {CalendarSchedule} from './domain';
import s from './personal-workbench.module.css';

export function CalendarEventScheduleFields({schedule,zone,onChange}:{
  schedule:CalendarSchedule|null;zone:string;onChange:(value:CalendarSchedule|null)=>void;
}){
  function changeKind(value:string){
    if(value==='all-day')onChange({kind:'all-day',startDate:'',endDate:''});
    else if(value==='timed')onChange({kind:'timed',startAt:'',endAt:'',timeZone:zone});
    else onChange(null);
  }
  return <>
    <label>时间类型<select aria-label="时间类型" value={schedule?.kind??'unscheduled'} onChange={event=>changeKind(event.target.value)}>
      <option value="unscheduled">未排期</option><option value="all-day">全天</option><option value="timed">明确时刻</option>
    </select></label>
    {schedule?.kind==='all-day'&&<div className={s.formRow}>
      <label>开始日期<input type="date" required value={schedule.startDate} onChange={event=>onChange({...schedule,startDate:event.target.value})}/></label>
      <label>结束日期（不含）<input type="date" required value={schedule.endDate} onChange={event=>onChange({...schedule,endDate:event.target.value})}/></label>
    </div>}
    {schedule?.kind==='timed'&&<>
      <label>开始时刻（含偏移）<input required value={schedule.startAt} placeholder="2030-11-05T09:00:00+08:00" onChange={event=>onChange({...schedule,startAt:event.target.value})}/></label>
      <label>结束时刻（含偏移）<input required value={schedule.endAt} placeholder="2030-11-05T10:00:00+08:00" onChange={event=>onChange({...schedule,endAt:event.target.value})}/></label>
      <label>事件时区<input required value={schedule.timeZone} onChange={event=>onChange({...schedule,timeZone:event.target.value})}/></label>
      <p className={s.meta}>时刻需带 Z 或明确偏移。夏令时重复时刻请明确选择偏移。</p>
    </>}
  </>;
}
