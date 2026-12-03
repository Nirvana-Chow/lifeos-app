'use client';
import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import Link from 'next/link';
import {CalendarEventScheduleFields} from '../calendar-candidate/event-schedule-fields';
import type {CalendarSchedule} from '../calendar-candidate/domain';
import type {CalendarBinding} from '../calendar-candidate/personal-client';
import type {CalendarRecord} from '../calendar-candidate/personal-projection';
import s from '../calendar-candidate/personal-workbench.module.css';
import {Button} from '../ui-review/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '../ui-review/ui/dialog';
import {CookingPlanNotCreated,freezeCookingPlan,keepCookingPlan,readCookingPlan,readPendingCookingPlan,submitCookingPlan,type CookingPlanCommand} from './plan-client';

export type CookingPlanRecipe={id:string;sourceUrl?:string;title?:string};
export type CookingPlanNavigation={
  enabled:boolean;recipe?:CookingPlanRecipe;onDismiss:()=>void;onSaved:(id:string)=>void;
};
type EditorProps={
  active:boolean;writable:boolean;binding:CalendarBinding;zone:string;plan:CookingPlanNavigation;
  guard:RefObject<(()=>boolean)|null>;
};

export function CookingPlanEditor({active,writable,binding,zone,plan,guard}:EditorProps){
  const [pending,setPending]=useState<CookingPlanCommand|null>(null);
  const [ready,setReady]=useState(false),[storageError,setStorageError]=useState(false);
  const [schedule,setSchedule]=useState<CalendarSchedule|null>(null);
  const [dismissed,setDismissed]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [rejection,setRejection]=useState<{recipeId:string;sourceUrl?:string;message:string;offerOriginalRecipe:boolean}|null>(null);
  const writer=useRef<AbortController|null>(null),activeRef=useRef(active),writableRef=useRef(writable);
  const recipeId=plan.recipe?.id;
  const sourceUrl=plan.recipe?.sourceUrl;
  const scopedStore=useRef(binding);
  const requested=!!recipeId&&dismissed!==recipeId;
  const open=active&&(!!pending||requested);
  const recipeTitle=pending&&pending.body.recipeId!==recipeId?undefined:plan.recipe?.title;
  const confirmedSource=pending?pending.body.expectedSourceUrl:sourceUrl;
  const declined=!!rejection&&rejection.recipeId===recipeId&&rejection.sourceUrl===sourceUrl;
  const dirty=requested&&schedule!==null;

  useLayoutEffect(()=>{
    activeRef.current=active;
    if(!active)writer.current?.abort();
    return()=>{activeRef.current=false;writer.current?.abort();};
  },[active]);
  useLayoutEffect(()=>{writableRef.current=writable;},[writable]);
  useEffect(()=>{
    if(!active)return;
    try{
      setPending(readPendingCookingPlan(sessionStorage,scopedStore.current));
      setStorageError(false);
    }catch(cause){
      setStorageError(true);
      setError(cause instanceof Error?cause.message:'浏览器暂不能保留原请求。');
    }finally{setReady(true);}
  },[active]);
  useEffect(()=>{
    const hide=()=>{if(document.visibilityState==='hidden')writer.current?.abort();};
    const onPageHide=()=>writer.current?.abort();
    const beforeUnload=(event:BeforeUnloadEvent)=>{
      if(!dirty&&!writer.current&&!pending)return;
      event.preventDefault();event.returnValue='';
    };
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',onPageHide);
    window.addEventListener('beforeunload',beforeUnload);
    return()=>{
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',onPageHide);
      window.removeEventListener('beforeunload',beforeUnload);
    };
  },[dirty,pending]);

  function canLeave(){
    if(writer.current||pending)return false;
    if(dirty&&!window.confirm('放弃尚未保存的日程修改？'))return false;
    return true;
  }
  useLayoutEffect(()=>{
    guard.current=canLeave;
    return()=>{guard.current=null;};
  });
  function dismiss(){
    if(!canLeave())return;
    setSchedule(null);
    setDismissed(recipeId??null);
    plan.onDismiss();
  }

  async function save(){
    if(!activeRef.current||!writable||writer.current||!ready||storageError)return;
    const own=scopedStore.current;
    const controller=new AbortController();
    writer.current=controller;
    setBusy(true);setError('');
    let command:CookingPlanCommand|undefined;
    try{
      if(!pending&&(!recipeId||!recipeTitle||!sourceUrl||declined))return;
      command=pending??freezeCookingPlan(own,recipeId!,sourceUrl!,schedule);
      keepCookingPlan(sessionStorage,own,command);
      setPending(command);
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(12_000)]);
      const request:typeof fetch=(url,init)=>{
        if(!activeRef.current||document.visibilityState==='hidden')return Promise.reject(Error('当前私人空间已隐藏。'));
        if(init?.method==='POST'&&!writableRef.current)return Promise.reject(Error('当前写入权限已失效。'));
        signal.throwIfAborted();
        return fetch(url,{...init,signal});
      };
      const saved=await submitCookingPlan(request,sessionStorage,own,command,signal);
      if(!activeRef.current||signal.aborted)return;
      setPending(null);setSchedule(null);setDismissed(recipeId??null);
      plan.onSaved(saved.id);
    }catch(cause){
      if(activeRef.current&&cause instanceof CookingPlanNotCreated&&command){
        setPending(null);
        setRejection({recipeId:command.body.recipeId,sourceUrl:command.body.expectedSourceUrl,
          message:cause.message,offerOriginalRecipe:cause.code==='COOKING_PLAN_SOURCE_CHANGED'});
      }else if(activeRef.current)setError(cause instanceof Error?cause.message:'暂时无法确认保存。');
    }finally{
      writer.current=null;
      setBusy(false);
    }
  }

  const rejectionNotice=rejection&&<p role="status">{rejection.message}{' '}
    <Link className="underline" href={rejection.offerOriginalRecipe?'/personal/cooking/'+rejection.recipeId:'/personal/cooking'}
      onNavigate={event=>{if(!canLeave())event.preventDefault();}}>{rejection.offerOriginalRecipe?'重新打开菜谱':'返回菜谱库'}</Link>
  </p>;
  return <>
  {active&&!open&&rejectionNotice}
  <Dialog open={open} onOpenChange={value=>{if(!value)dismiss();}}>
    <DialogContent className={s.editor} showCloseButton={false} aria-describedby="cooking-plan-description"
      onEscapeKeyDown={event=>{if(writer.current||pending)event.preventDefault();}}
      onPointerDownOutside={event=>{event.preventDefault();dismiss();}}>
      <header>
        <div><DialogTitle>{pending?'待确认菜谱安排':'安排菜谱'}</DialogTitle>
          <DialogDescription id="cooking-plan-description">{recipeTitle??'保留原菜谱来源与当前日程安排。'}</DialogDescription>
        </div>
        <Button variant="ghost" disabled={busy||!!pending} onClick={dismiss}>关闭</Button>
      </header>
      {confirmedSource&&<a className="underline" href={confirmedSource} target="_blank" rel="noreferrer">查看确认的菜谱版本</a>}
      {error&&<p role="alert">{error}</p>}
      {!pending&&(declined||!requested)&&rejectionNotice}
      {pending?<div className={s.pending} role="status">
        <p>保存结果尚未确认，原请求已保留。</p>
        <Button variant="outline" disabled={busy||!writable||!ready} onClick={()=>void save()}>重试原请求</Button>
      </div>:<form onSubmit={event=>{event.preventDefault();void save();}}>
        <fieldset disabled={busy||!ready||!writable||storageError||!recipeTitle||!sourceUrl||declined}>
          <CalendarEventScheduleFields schedule={schedule} zone={zone} onChange={setSchedule}/>
          <Button type="submit">保存安排</Button>
        </fieldset>
        {!writable&&<p role="status">当前日程仅可读取。</p>}
        {!recipeTitle&&!declined&&<p role="status">当前菜谱来源不可用于新安排。{' '}
          <Link className="underline" href="/personal/cooking">返回菜谱库</Link>
        </p>}
      </form>}
    </DialogContent>
  </Dialog></>;
}

export function CookingPlanOrigin({binding,entry,mayLeave}:{
  binding:CalendarBinding;entry:CalendarRecord;mayLeave:()=>boolean;
}){
  const {ownerId,spaceId}=binding,{id,revision}=entry,sourceId=entry.source.id;
  const key=JSON.stringify([ownerId,spaceId,id,sourceId,revision]);
  const [found,setFound]=useState<{key:string;href:string}|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)]);
    void readCookingPlan((url,init)=>fetch(url,{...init,signal}),{ownerId,spaceId},id).then(({plan,recipeHref})=>{
      if(!signal.aborted&&plan.entry.source.id===sourceId&&plan.entry.revision===revision)setFound({key,href:recipeHref});
    }).catch(()=>{});
    return()=>controller.abort();
  },[key,ownerId,spaceId,id,sourceId,revision]);
  if(found?.key!==key)return null;
  return found.href.startsWith('/personal/cooking/')?
    <Link className="underline" href={found.href+'?'+new URLSearchParams({fromSchedule:id})} onNavigate={event=>{if(!mayLeave())event.preventDefault();}}>查看固定菜谱</Link>:
    <a className="underline" href={found.href} target="_blank" rel="noreferrer">查看固定菜谱</a>;
}
