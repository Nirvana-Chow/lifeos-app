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

type Source<T> = {state:'loading'|'unavailable'|'rate-limited'} | {state:'ready'; value:T};
const rateLimited = Symbol();
const rateLimitMessage = '访问过频，请稍后重试。';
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

type Access = 'checking'|'allowed'|'closed';

function useSource<T>(scope:string|null, access:Access, readRevision:number, read:(fetcher:typeof fetch,scope:string)=>Promise<T>) {
  const [result,setResult] = useState<{scope:string;state:Source<T>}|null>(null);
  const actions = useRef<{verify:(access:Access)=>void;refreshAfterSave:()=>void;retry:()=>void}|null>(null);
  const refreshAfterSave = useCallback(()=>actions.current?.refreshAfterSave(),[]);
  const retry = useCallback(()=>actions.current?.retry(),[]);
  useEffect(()=>{
    if (!scope) {setResult(null);return;}
    const verified = scope;
    let pending: AbortController | undefined;
    let currentAccess:Access = 'closed';
    let covered=false, afterSave=false;
    function cancel(){
      pending?.abort();
      pending=undefined;
      covered=false;
      setResult(null);
    }
    function refresh(keepCurrent=false) {
      if (document.visibilityState==='hidden') return;
      pending?.abort();
      if (!keepCurrent) setResult({scope:verified,state:{state:'loading'}});
      const controller = new AbortController();
      pending = controller;
      const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)]);
      const fetcher:typeof fetch = async (url,init) => {
        const response = await fetch(url,{...init,signal});
        if (response.status === 429) throw rateLimited;
        return response;
      };
      void read(fetcher,verified).then(
        value=>{
          if(!controller.signal.aborted){
            setResult({scope:verified,state:signal.aborted?{state:'unavailable'}:{state:'ready',value}});
          }
        },
        error=>{if(!controller.signal.aborted)setResult({scope:verified,state:{state:error===rateLimited?'rate-limited':'unavailable'}});},
      ).finally(()=>{if(pending===controller)pending=undefined;});
    }
    function hide(){if(document.visibilityState==='hidden')cancel();}
    actions.current={
      verify(next){
        currentAccess=next;
        if(next==='checking'){covered ||= !!pending;return;}
        if(next==='closed'){afterSave=false;cancel();return;}
        if(afterSave||!covered&&!pending)refresh(afterSave);
        afterSave=false;covered=false;
      },
      refreshAfterSave(){
        if(currentAccess==='allowed')refresh(true);
        else if(currentAccess==='checking')afterSave=true;
      },
      retry(){if(currentAccess==='allowed'&&!pending)refresh();},
    };
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',cancel);
    return ()=>{
      actions.current=null;
      pending?.abort();
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',cancel);
    };
  },[scope,read]);
  useEffect(()=>{actions.current?.verify(access);},[scope,access,readRevision]);
  const visible:Source<T> = !scope||access==='closed' ? {state:'unavailable'}
    : access==='allowed'&&result?.scope===scope ? result.state : {state:'loading'};
  return [visible,refreshAfterSave,retry] as const;
}

function OverviewPanel({title,action,children,panelRef}: {title:string;action?:ReactNode;children:ReactNode;panelRef?:Ref<HTMLElement>}) {
  return <section ref={panelRef} className={`lo-panel ${s.panel}`} aria-label={title}>
    <div className={`lo-panel-heading ${s.heading}`}><h2>{title}</h2>{action}</div>
    {children}
  </section>;
}

export function DailyOverview({state,scope,showTasks,checking,readRevision,scheduleHref,journalHref,onTasks,renderTask}:{
  state:WorkspaceState;scope:string|null;showTasks:boolean;checking:boolean;readRevision:number;scheduleHref?:string;journalHref?:string;
  onTasks:()=>void;renderTask:(row:TaskRow)=>ReactNode;
}) {
  const calendarAccess=checking?'checking':scheduleHref?'allowed':'closed';
  const journalAccess=checking?'checking':journalHref?'allowed':'closed';
  const [calendar,,retryCalendar] = useSource(scope,calendarAccess,readRevision,upcoming);
  const [memos,refreshMemos,retryMemos] = useSource(scope,journalAccess,readRevision,loadRecentMemos);
  const [thoughtWrite] = useSource(scope,journalAccess,readRevision,canAddThought);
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
      <OverviewPanel panelRef={calendarPanel} title="近期日程" action={scheduleHref && <div className="flex flex-wrap justify-end">
        <Button variant="ghost" asChild><a href={scheduleHref}>查看日程</a></Button>
        {calendar.state==='rate-limited'&&<Button variant="outline" onClick={retryCalendar}>重试读取日程</Button>}
      </div>}>
        {calendar.state === 'ready' ? <>
          {calendar.value.rows.length ? <ul className={s.rows}>{calendar.value.rows.map(row=><li key={row.id}><a id={'overview-calendar-'+row.recordId}
            href={scheduleHref+'?'+new URLSearchParams({record:row.recordId,from:'overview'})}>{row.title}</a><time dateTime={row.day}>{row.day} · {row.label}</time></li>)}</ul>
            : <p className="lo-empty-compact">未来 7 天暂无已读取的日程</p>}
          {calendar.value.appleMissing && <p className={s.note}>Apple 日历尚未连接</p>}
        </> : <p className="lo-empty-compact" role="status">{calendar.state === 'loading'?'正在读取日程…':calendar.state==='rate-limited'?rateLimitMessage:'近期日程暂不可用'}</p>}
      </OverviewPanel>
    </div>
    <OverviewPanel title="最近思考" action={journalHref && <div className="flex flex-wrap justify-end">
      <Button variant="ghost" asChild><a href={journalHref}>查看记录</a></Button>
      {memos.state==='rate-limited'&&<Button variant="outline" onClick={retryMemos}>重试读取最近思考</Button>}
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
      </li>)}</ul> : <p className="lo-empty-compact">{memos.value.classificationPending?'部分记录分类待核对':'暂无已核对的随手记或思考'}</p> : <p className="lo-empty-compact" role="status">{memos.state === 'loading'?'正在读取随手记…':memos.state==='rate-limited'?rateLimitMessage:'随手记暂不可用'}</p>}
      {thought&&<ThoughtEditor type="journal" writeJournal composeThought
        journalDay={thought.date} navigationGuard={thoughtGuard} onJournalSaved={thoughtSaved}
        thoughtPopup={{scope:thought.scope,onDismiss:dismissThought}}/>}
    </OverviewPanel>
  </div>;
}
