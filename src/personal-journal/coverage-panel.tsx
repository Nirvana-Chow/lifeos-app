'use client';
import {useEffect,useMemo,useState,type MouseEvent} from 'react';
import {Button} from '../ui-review/ui/button';
import {validateCalendarDate} from '../calendar-candidate/domain';
import {journalMonthDays,projectJournalPeriod,shiftJournalMonth,type JournalPeriod} from './journal-period';
import type {JournalHistory,JournalListRow} from './history';
import {projectSimilarDays,type SimilarDayInput} from './similar-days';
import s from './coverage.module.css';

type OpenOriginal=(event:MouseEvent<HTMLAnchorElement>,id:string,requireTopicAccess?:boolean)=>void;
type VerifyTopics=(signal:AbortSignal)=>Promise<boolean|undefined>;
const labels:Record<JournalPeriod,string>={day:'日',week:'周',month:'月',quarter:'季度',year:'年'};
const weekdays=['一','二','三','四','五','六','日'];
const snapshotTime=new Intl.DateTimeFormat('sv-SE',{
 timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
function JournalReferences({rows,onOpen,label='日记'}:{rows:JournalListRow[];onOpen:OpenOriginal;label?:string}){
 const [limit,setLimit]=useState(20),shown=rows.slice(0,limit);
 return <>
  <p className={s.meta}>显示 {shown.length} / {rows.length} 条{label}</p>
  {rows.length>0&&<ul className={s.records}>{shown.map(row=><li key={row.id}>
   <div className={s.recordHeading}><span className={s.date}>{row.occurredOn??'日期未知'}</span><a href={row.href} onClick={event=>onOpen(event,row.id)}>{row.title}</a><span className={s.meta}>版本 {row.revision}</span></div>
   <p className={s.excerpt}>{row.calendarExcerpt}</p>
   <details><summary>来源引用</summary><p className={s.identifier}>记录 ID：{row.id}<br/>来源 ID：{row.sourceId}<br/>读取版本：{row.revision}</p></details>
  </li>)}</ul>}
  {shown.length<rows.length&&<Button type="button" variant="outline" onClick={()=>setLimit(previous=>previous+20)}>显示更多{label}</Button>}
 </>;
}

const similarDayLimit=5;
const topicLimit=5;
const referenceLimit=3;
const similarDayMessages={
 unauthorized:'当前无法读取关联主题。',
 unknown:'暂时无法完整核对关联主题。',
 future:'所选日期尚未到来。',
 'no-topics':'所选日期没有已核对的可匹配主题。',
};

type SimilarDaysProps={input:SimilarDayInput;date:string;onOpen:OpenOriginal;onVerifyTopics:VerifyTopics};

function SimilarDays(props:SimilarDaysProps){
 const [expanded,setExpanded]=useState(false);
 return <details className={s.similarDays} onToggle={event=>setExpanded(event.currentTarget.open)}>
  <summary>相似的一天</summary>
  {expanded&&<SimilarDayResults key={props.date} {...props}/>}
 </details>;
}

function SimilarDayResults({input,date,onOpen,onVerifyTopics}:SimilarDaysProps){
 const [verified,setVerified]=useState<{input:SimilarDayInput;state:'allowed'|'unauthorized'|'unknown'}|null>(null);
 useEffect(()=>{
  if(input.state!=='ready')return;
  const request=new AbortController();
  // A disclosure disposed during mounting should never start a read.
  queueMicrotask(()=>{
   if(request.signal.aborted)return;
   void onVerifyTopics(request.signal).then(allowed=>{
    if(!request.signal.aborted)setVerified({input,state:allowed===undefined?'unknown':allowed?'allowed':'unauthorized'});
   },()=>{
    if(!request.signal.aborted)setVerified({input,state:'unknown'});
   });
  });
  return()=>request.abort();
 },[input,onVerifyTopics]);
 const result=useMemo(()=>{
  if(input.state!=='ready')return input;
  if(verified?.input!==input)return null;
  return verified.state==='allowed'?projectSimilarDays(input,date):{state:verified.state};
 },[input,date,verified]);
 return <section aria-label="相似的一天">
   <p className={s.meta}>按已核对的同一关联主题比较更早的日记和 Memos。共同主题多的在前，再按日期从近到远排序。</p>
   {result&&'incomplete' in result&&result.incomplete&&<p className={s.meta}>部分记录的主题引用待核对，结果可能不完整。</p>}
   {!result?<p role="status">正在核对关联主题…</p>
    :result.state!=='ready'?<p role="status">{similarDayMessages[result.state]}</p>
    :result.days.length===0?<p role="status">已核对的记录中没有同主题的更早日期。</p>
    :<>
     {result.days.length>similarDayLimit&&<p className={s.meta}>显示前 {similarDayLimit} 天，共 {result.days.length} 天。</p>}
     <ul className={s.records}>{result.days.slice(0,similarDayLimit).map(day=><li key={day.date}>
      <time dateTime={day.date}>{day.date}</time>
      {day.reasons.length>topicLimit&&<p className={s.meta}>显示 {topicLimit} 个共同主题，共 {day.reasons.length} 个。</p>}
      {day.reasons.slice(0,topicLimit).map(reason=><div key={reason.id}>
       <p className={s.meta}>共同主题 {reason.title}</p>
       <div className={s.recordHeading}>{reason.references.slice(0,referenceLimit).map(ref=><a key={ref.id} href={ref.href}
        onClick={event=>onOpen(event,ref.id,true)}>{ref.title}<small className={s.meta}> · {ref.source==='memos'?'Memos':'日记'} · 版本 {ref.revision}</small></a>)}</div>
       {reason.references.length>referenceLimit&&<p className={s.meta}>显示 {referenceLimit} 条来源，共 {reason.references.length} 条。</p>}
      </div>)}
     </li>)}</ul>
    </>}
 </section>;
}

type JournalCoverageProps={
 history:JournalHistory<JournalListRow>;
 memos:JournalHistory<JournalListRow>;
 similarDays:SimilarDayInput|null;
 onVerifyTopics:VerifyTopics;
 onOpen:OpenOriginal;
 period:JournalPeriod;
 onPeriodChange:(period:JournalPeriod)=>void;
 date:string;
 onDateChange:(date:string)=>void;
};

/** Read-only views of the same complete, owner-verified snapshot as journal history. */
export function JournalCoveragePanel({history,memos,similarDays,onVerifyTopics,onOpen,period,onPeriodChange,date,onDateChange}:JournalCoverageProps){
 const [inputError,setInputError]=useState('');
 const month=useMemo(()=>journalMonthDays(date,[...history.rows,...memos.rows]),[date,history.rows,memos.rows]);
 const selection=useMemo(()=>projectJournalPeriod(history,date,period),[history,date,period]);
 const memoSelection=useMemo(()=>projectJournalPeriod(memos,date,period),[memos,date,period]);
 const previous=shiftJournalMonth(date,-1),next=shiftJournalMonth(date,1),coverage=history.coverage;
 function select(value:string,grain=period){onDateChange(value);onPeriodChange(grain);setInputError('');}
 function enterDate(value:string){try{validateCalendarDate(value);select(value);}catch{setInputError('请选择有效的参考日期。');}}
 return <section className={s.panel} aria-label="日记日历与周期资料">
  <div className={s.heading}><div><h2>日记日历</h2><p className={s.meta}>北京时间 {history.today}</p></div><Button type="button" variant="outline" onClick={()=>select(history.today,'day')}>回到今天</Button></div>
  <p className={s.meta}>当前已接入 {coverage.count} 条日记：{coverage.dated} 条有记录日期，{coverage.undated} 条日期未知。{coverage.from&&coverage.to?<>已知日期范围 {coverage.from} 至 {coverage.to}。</>:'尚无已知日期范围。'}</p>
  <div className={s.layout}>
   <div className={s.month}>
    <div className={s.monthHeading}><Button type="button" variant="ghost" disabled={!previous} onClick={()=>previous&&select(previous,'month')}>上个月</Button><h3 aria-live="polite">{month.month}</h3><Button type="button" variant="ghost" disabled={!next} onClick={()=>next&&select(next,'month')}>下个月</Button></div>
    <div className={s.calendarWrap}><table className={s.calendar} aria-label={month.month+' 记录月历'}><thead><tr>{weekdays.map(day=><th key={day} scope="col">周{day}</th>)}</tr></thead><tbody>{Array.from({length:month.cells.length/7},(_,week)=><tr key={week}>{month.cells.slice(week*7,week*7+7).map((cell,day)=><td key={day}>{cell&&<button type="button" aria-label={cell.date+'，'+(cell.date>history.today?'未到日期':cell.count+' 条记录')} aria-pressed={cell.date===date} aria-current={cell.date===history.today?'date':undefined} className={s.day} onClick={()=>select(cell.date,'day')}><span>{Number(cell.date.slice(8))}</span>{cell.date<=history.today&&cell.count>0&&<small>{cell.count} 条</small>}</button>}</td>)}</tr>)}</tbody></table></div>
    <p className={s.meta}>周一开始。数字是当前库内已核对的记录条数。</p>
   </div>
   <div className={s.period}>
    <h3>周期资料</h3>
    <div className={s.controls}><label>参考日期<input aria-label="参考日期" type="date" min="0001-01-01" max="9999-12-31" value={date} onChange={event=>enterDate(event.target.value)} aria-invalid={!!inputError}/></label><label>资料周期<select aria-label="资料周期" value={period} onChange={event=>onPeriodChange(event.target.value as JournalPeriod)}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
    {inputError&&<p role="alert">{inputError}</p>}
    <p className={s.range}>{selection.range.from} 至 {selection.range.to}（含首尾日）</p>
    {period==='day'&&similarDays&&<SimilarDays input={similarDays} date={date} onOpen={onOpen} onVerifyTopics={onVerifyTopics}/>}
    {selection.range.from>history.today?<p role="status">此周期尚未开始。</p>:<>
    <details>
     <summary>核对本期复盘资料</summary>
     <section aria-label="本期复盘资料核对">
      <p className={s.meta}>快照读取时间（北京时间）：<time dateTime={history.observedAt}>{snapshotTime.format(new Date(history.observedAt))}</time></p>
      <p>日记 {selection.rows.length} 条，已核对随手记 {memoSelection.rows.length} 条。</p>
      <p className={s.meta}>日期未知的记录未计入本期。</p>
     </section>
    </details>
    <h4>Memos</h4>
    {memoSelection.rows.length>0?<JournalReferences key={'memos'+period+date} rows={memoSelection.rows} onOpen={onOpen} label="随手记"/>:<p className={s.meta}>当前库内没有这个周期的已核对随手记。</p>}
    <h4>日记</h4>
    <p aria-live="polite">已保存 {selection.rows.length} 条，分布在 {selection.recordedDays} 个记录日期。</p>
    {!selection.rows.length&&<p>当前库内没有这个周期的有日期日记。</p>}
    <JournalReferences key={period+date} rows={selection.rows} onOpen={onOpen}/>
    </>}
   </div>
  </div>
  <section className={s.undated} aria-label="日期未知的日记"><h3>日期未知的日记</h3><p className={s.meta}>以下 {selection.undated.length} 条未分配到任何周期；不使用创建或更正时间补造记录日期。</p><JournalReferences rows={selection.undated} onOpen={onOpen}/></section>
  {memoSelection.undated.length>0&&<section className={s.undated} aria-label="日期未知的随手记"><h3>日期未知的随手记</h3><JournalReferences rows={memoSelection.undated} onOpen={onOpen} label="随手记"/></section>}
  <p className={s.meta}>以上只覆盖已接入当前库的日记，历史完整性未知；不能据此推断某天没有发生事情。当前展示资料与原文引用，尚未生成每日、周、月、季度或年度总结。</p>
 </section>;
}
