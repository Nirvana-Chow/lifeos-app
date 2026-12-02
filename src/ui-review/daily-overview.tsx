'use client';

import dynamic from 'next/dynamic';
import {useCallback, useEffect, useRef, useState, type ReactNode, type Ref} from 'react';
import {readPersonalCalendarSnapshot, readPersonalCalendarStatus} from '../calendar-candidate/personal-client.ts';
import {dateInCalendarZone, shiftCalendarDate} from '../calendar-candidate/personal-projection.ts';
import {loadRecentMemos} from '../personal-journal/recent-memos.ts';
import {useActiveContentGuard} from '../personal-candidate/workspace-route-context';
import type {TaskRow, WorkspaceState} from './contract.ts';
import {filterTasks, metricTaskFilter} from './selectors.ts';
import {Button} from './ui/button';
import {verifiedModuleScope} from './owner-modules';
import s from './daily-overview.module.css';

type Source<T> = {state:'loading'|'unavailable'} | {state:'ready'; value:T};
const shanghai = 'Asia/Shanghai';
const ThoughtEditor = dynamic(
  () => import('../personal-candidate/record-workbench').then(module => module.PersonalRecordWorkbench),
  {loading:()=> <p role="status">正在打开思考编辑器…</p>},
);
const clock = new Intl.DateTimeFormat('zh-CN', {timeZone:shanghai,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

async function upcoming(fetcher: typeof fetch, scope: string) {
  const binding = await readPersonalCalendarStatus(fetcher);
  if (!binding.configured || JSON.stringify([binding.ownerId,binding.spaceId]) !== scope) throw Error();
  const from = dateInCalendarZone(new Date().toISOString(), shanghai);
  const snapshot = await readPersonalCalendarSnapshot(fetcher, binding, {
    from, to:shiftCalendarDate(from,7), timeZone:shanghai, search:'', calendarKind:'event', limit:40,
  });
  const current = await readPersonalCalendarStatus(fetcher);
  if (!current.configured || JSON.stringify([current.ownerId,current.spaceId]) !== scope) throw Error();
  const entries = new Map(snapshot.entries.map(row=>[row.id,row]));
  const observedDay = dateInCalendarZone(snapshot.observedAt, shanghai);
  const rows = snapshot.projection.occurrences.flatMap(row=>{
    const entry = entries.get(row.recordId), day = row.days.find(date=>date>=observedDay);
    const fields = entry?.fields;
    if (!entry || !fields || !day || fields.personal.calendarKind !== 'event' || !fields.personal.schedule) return [];
    const schedule = fields.personal.schedule;
    if (schedule.kind === 'all-day') return [{id:row.occurrenceId,recordId:entry.id,title:fields.title,day, label:'全天', sortTime:''}];
    if (Date.parse(schedule.endAt)<=Date.parse(snapshot.observedAt)) return [];
    const started = Date.parse(schedule.startAt)<=Date.parse(snapshot.observedAt);
    return [{id:row.occurrenceId,recordId:entry.id,title:fields.title,day, label:started?'进行中':clock.format(new Date(schedule.startAt)),sortTime:schedule.startAt}];
  }).sort((a,b)=>a.day.localeCompare(b.day)||a.sortTime.localeCompare(b.sortTime));
  return {rows:rows.slice(0,5), appleMissing:!snapshot.sources.some(source=>source.id==='apple-calendar'&&source.connected)};
}

async function canAddThought(fetcher:typeof fetch,scope:string) {
  const response=await fetcher('/api/platform/personal/status',{credentials:'same-origin',cache:'no-store'});
  if(!response.ok)return false;
  const status=await response.json();
  return verifiedModuleScope(status)===scope&&status.writable===true&&Array.isArray(status.allowedTypes)&&
    status.allowedTypes.includes('journal')&&status.allowedTypes.includes('topic');
}

function useSource<T>(scope:string|null, read:(fetcher:typeof fetch,scope:string)=>Promise<T>) {
  const [result,setResult] = useState<{scope:string;state:Source<T>}|null>(null);
  const reload = useRef<(()=>void)|null>(null);
  const refreshAfterSave = useCallback(()=>reload.current?.(),[]);
  useEffect(()=>{
    if (!scope) {setResult(null);return;}
    const verified = scope;
    let pending: AbortController | undefined;
    function refresh(keepCurrent = false) {
      pending?.abort();
      if (!keepCurrent || document.visibilityState === 'hidden') setResult({scope:verified,state:{state:'loading'}});
      if (document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      pending = controller;
      const {signal} = controller;
      void read((url,init)=>fetch(url,{...init,signal}),verified).then(
        value=>{if(!signal.aborted)setResult({scope:verified,state:{state:'ready',value}});},
        ()=>{if(!signal.aborted)setResult({scope:verified,state:{state:'unavailable'}});},
      );
    }
    const onForeground = () => refresh();
    reload.current=()=>refresh(true);
    onForeground();
    window.addEventListener('focus',onForeground);
    document.addEventListener('visibilitychange',onForeground);
    return ()=>{
      reload.current=null;
      pending?.abort();
      window.removeEventListener('focus',onForeground);
      document.removeEventListener('visibilitychange',onForeground);
    };
  },[scope,read]);
  const visible:Source<T> = !scope ? {state:'unavailable'} : result?.scope===scope ? result.state : {state:'loading'};
  return [visible,refreshAfterSave] as const;
}

function OverviewPanel({title,action,children,panelRef}: {title:string;action?:ReactNode;children:ReactNode;panelRef?:Ref<HTMLElement>}) {
  return <section ref={panelRef} className={`lo-panel ${s.panel}`} aria-label={title}>
    <div className={`lo-panel-heading ${s.heading}`}><h2>{title}</h2>{action}</div>
    {children}
  </section>;
}

export function DailyOverview({state,scope,showTasks,scheduleHref,journalHref,onTasks,renderTask}:{
  state:WorkspaceState;scope:string|null;showTasks:boolean;scheduleHref?:string;journalHref?:string;
  onTasks:()=>void;renderTask:(row:TaskRow)=>ReactNode;
}) {
  const [calendar] = useSource(scope && scheduleHref ? scope : null,upcoming);
  const [memos,refreshMemos] = useSource(scope && journalHref ? scope : null,loadRecentMemos);
  const [thoughtWrite] = useSource(scope && journalHref ? scope : null,canAddThought);
  const calendarPanel = useRef<HTMLElement>(null);
  const returnedCalendar = useRef('');
  useEffect(()=>{
    const hash=window.location.hash.slice(1);
    if(!hash.startsWith('overview-calendar-')||returnedCalendar.current===hash||
      !scope||!scheduleHref||calendar.state==='loading')return;
    const target=Array.from(calendarPanel.current?.querySelectorAll<HTMLAnchorElement>('a')??[])
      .find(link=>link.id===hash)??calendarPanel.current?.querySelector<HTMLAnchorElement>('a[href]');
    if(target){
      returnedCalendar.current=hash;
      target.focus();
    }
  },[calendar,scheduleHref,scope]);
  const [thought,setThought] = useState<{scope:string;date:string}|null>(null);
  const thoughtTrigger = useRef<HTMLButtonElement>(null);
  const restoreThoughtFocus = useRef(false);
  const setThoughtTrigger = useCallback((button:HTMLButtonElement|null)=>{
    thoughtTrigger.current=button;
    if(!button||!restoreThoughtFocus.current)return;
    restoreThoughtFocus.current=false;
    if(document.activeElement===document.body)button.focus({preventScroll:true});
  },[]);
  const thoughtGuard = useRef<(()=>boolean)|null>(null);
  const mayLeave = useCallback(()=>thoughtGuard.current?.()!==false,[]);
  useActiveContentGuard(mayLeave);
  const dismissThought = useCallback(()=>{
    setThought(null);
    requestAnimationFrame(()=>{
      const button=thoughtTrigger.current;
      if(button)button.focus({preventScroll:true});
      // Foreground revalidation can temporarily remove the trigger.
      else restoreThoughtFocus.current=true;
    });
  },[]);
  const thoughtSaved = useCallback(()=>{
    dismissThought();
    refreshMemos();
  },[dismissThought,refreshMemos]);
  const tasks = showTasks && state.status === 'ready' ? filterTasks(state.data.tasks, metricTaskFilter('pending')) : null;
  const partial = state.status === 'ready' && state.data.coverage === 'partial';
  return <div className={s.overview}>
    <div className={s.previews}>
      <OverviewPanel title="未完待办" action={<Button variant="ghost" aria-label="查看全部未完待办" data-workspace-nav onClick={onTasks}>查看全部</Button>}>
        {tasks?.length ? <div className={`lo-overview-task-list ${s.tasks}`}>{tasks.slice(0,6).map(renderTask)}</div>
          : <p className="lo-empty-compact">{!tasks || partial ? '未完待办暂不可用' : '暂无未完待办'}</p>}
        {partial && tasks?.length ? <p className={s.note}>仅显示已读取的待办</p> : null}
      </OverviewPanel>
      <OverviewPanel panelRef={calendarPanel} title="近期日程" action={scheduleHref && <Button variant="ghost" asChild><a href={scheduleHref}>查看日程</a></Button>}>
        {calendar.state === 'ready' ? <>
          {calendar.value.rows.length ? <ul className={s.rows}>{calendar.value.rows.map(row=><li key={row.id}><a id={'overview-calendar-'+row.recordId}
            href={scheduleHref+'?'+new URLSearchParams({record:row.recordId,from:'overview'})}>{row.title}</a><time dateTime={row.day}>{row.day} · {row.label}</time></li>)}</ul>
            : <p className="lo-empty-compact">未来 7 天暂无已读取的日程</p>}
          {calendar.value.appleMissing && <p className={s.note}>Apple 日历尚未连接</p>}
        </> : <p className="lo-empty-compact" role="status">{calendar.state === 'loading'?'正在读取日程…':'近期日程暂不可用'}</p>}
      </OverviewPanel>
    </div>
    <OverviewPanel title="最近思考" action={journalHref && <div className="flex flex-wrap justify-end">
      <Button variant="ghost" asChild><a href={journalHref}>查看记录</a></Button>
      {scope&&memos.state==='ready'&&thoughtWrite.state==='ready'&&thoughtWrite.value&&
        <Button ref={setThoughtTrigger} type="button" variant="outline" aria-haspopup="dialog"
          onClick={()=>setThought({scope,date:dateInCalendarZone(new Date().toISOString(),shanghai)})}>新增思考</Button>}
    </div>}>
      {memos.state === 'ready' ? memos.value.rows.length ? <ul className={`${s.rows} ${s.thoughts}`}>{memos.value.rows.map(row=><li key={row.id}>
        <div className={s.thoughtHeading}>
          <a href={row.href}>{row.title}</a>
          <div className={s.timestamps}>
            {row.recordedAt ? <time dateTime={row.recordedAt}>录入 {dateInCalendarZone(row.recordedAt,shanghai)} {clock.format(new Date(row.recordedAt))}</time> : <span className={s.date}>录入时间未知</span>}
            {row.occurredOn ? <time dateTime={row.occurredOn}>发生 {row.occurredOn}</time> : <span className={s.date}>发生日期未记录</span>}
          </div>
        </div>
        {row.text.trim() && row.text.trim() !== row.title.trim() && <p className={s.excerpt}>{row.text}</p>}
      </li>)}</ul> : <p className="lo-empty-compact">{memos.value.classificationPending?'部分记录分类待核对':'暂无已核对的随手记或思考'}</p> : <p className="lo-empty-compact" role="status">{memos.state === 'loading'?'正在读取随手记…':'随手记暂不可用'}</p>}
      {thought&&<ThoughtEditor type="journal" writeJournal composeThought
        journalDay={thought.date} navigationGuard={thoughtGuard} onJournalSaved={thoughtSaved}
        thoughtPopup={{scope:thought.scope,onDismiss:dismissThought}}/>}
    </OverviewPanel>
  </div>;
}
