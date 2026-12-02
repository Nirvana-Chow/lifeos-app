'use client';

import {createContext,useCallback,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {LoginPage} from '../personal-candidate/login';
import {OwnerPageVerification,OwnerSessionRecheck} from '../personal-candidate/privacy';
import {taskWorkspaceOwnerRechecked} from '../personal-candidate/task-read-recovery';
import type {LoginCapability} from '../platform/page-access';
import {checkDeviceSession,checkOwnerPageBinding,safeSessionReturn} from './client';
import s from './session.module.css';

type Phase='checking'|'active'|'locked'|'unavailable';
type CheckReason='foreground'|'requested'|'manual'|'after-login'|'poll';
const DeviceSessionActive=createContext(true);
export function useDeviceSessionActive(){return useContext(DeviceSessionActive);}

export function OwnerPageReadUnavailable(){
 return <main data-lifeos-surface="auth" className={s.lock}><section>
  <h1>私人页面暂时无法打开</h1>
  <button type="button" onClick={()=>location.reload()}>重新加载页面</button>
 </section></main>;
}

/** Keep the owner-bound page mounted and concealed until the server confirms access. */
export function DeviceSessionGuard({children,capability,mountedOwnerId}:{children:ReactNode;capability:LoginCapability;mountedOwnerId?:string}){
 const [phase,setPhase]=useState<Phase>('checking');
 const [authenticating,setAuthenticating]=useState(false);
 const [returnTo,setReturnTo]=useState('/personal');
 const ownedPage=useRef<HTMLDivElement>(null);
 const originalBinding=useRef<{ownerId:string;spaceId:string}|null>(null);
 const recheck=useRef<(reason:CheckReason)=>void>(()=>{});
 const requestVerification=useCallback(()=>recheck.current('requested'),[]);
 const native=capability.sessionDuration===true;

 useEffect(()=>{
  let mounted=true,request:{controller:AbortController;reason:CheckReason}|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
  let recoveryPending=false,checkedThisResume=false;
  const conceal=()=>{
   request?.controller.abort();
   request=undefined;
   checkedThisResume=false;
   clearTimeout(timer);
   clearTimeout(deadline);
   document.documentElement.style.visibility='hidden';
   setPhase('checking');
  };
  function armDeadline(expiresAt:number){
   const remaining=expiresAt-Date.now();
   if(remaining>0){
    deadline=setTimeout(()=>armDeadline(expiresAt),Math.min(remaining,2147483647));
    return;
   }
   conceal();
   void check('foreground');
  }
  async function check(reason:CheckReason){
   if(reason==='after-login')recoveryPending=true;
   if(!mounted||document.visibilityState==='hidden')return;
   if(request&&(reason==='poll'||reason==='foreground'&&request.reason!=='poll'))return;
   request?.controller.abort();
   if(reason!=='poll'){
    document.documentElement.style.visibility='hidden';
    setPhase('checking');
   }
   const taskPage=reason==='manual'&&location.pathname==='/personal'?location.href:null;
   clearTimeout(timer);
   const controller=new AbortController();
   request={controller,reason};
   const session=native?await checkDeviceSession(fetch,controller.signal):null;
   if(!mounted||request?.controller!==controller||controller.signal.aborted)return;
   const owner=session&&session.kind!=='active'?session:await checkOwnerPageBinding(fetch,controller.signal);
   if(!mounted||request?.controller!==controller||controller.signal.aborted)return;
   request=undefined;
   clearTimeout(deadline);
   const expiresAt=session?.kind==='active'?session.expiresAt:null;
   let outcome=owner.kind;
   if(owner.kind==='active'){
    const {ownerId,spaceId}=owner.binding,original=originalBinding.current;
    if((mountedOwnerId&&ownerId!==mountedOwnerId)||(original&&(ownerId!==original.ownerId||spaceId!==original.spaceId))||
     (expiresAt!==null&&expiresAt<=Date.now()))outcome='locked';
    else originalBinding.current=owner.binding;
   }
   document.documentElement.style.visibility=outcome==='active'?'':'hidden';
   if(outcome!=='active'){
    // A native modal remains in the browser top layer even when its page is hidden.
    // Close only this page's modals and keep their mounted fields for later reopening.
    for(const dialog of ownedPage.current?.querySelectorAll<HTMLDialogElement>('dialog:modal')??[])dialog.close();
   }
   setPhase(outcome);
   if(outcome==='locked')recoveryPending=true;
   if(outcome==='active'){
    setAuthenticating(false);
    if(recoveryPending){recoveryPending=false;window.dispatchEvent(new Event('lifeos-owner-session-restored'));}
    else if(taskPage===location.href)window.dispatchEvent(new Event(taskWorkspaceOwnerRechecked));
    if(expiresAt!==null)armDeadline(expiresAt);
   }
   timer=setTimeout(()=>void check('poll'),60000);
  }

  recheck.current=reason=>void check(reason);
  const foreground=()=>void check('foreground');
  const resume=()=>{
   if(document.visibilityState==='hidden'||checkedThisResume)return;
   checkedThisResume=true;
   foreground();
  };
  const pageShow=(event:Event)=>{if('persisted' in event)resume();else requestVerification();};
  const visibility=()=>{if(document.visibilityState==='hidden')conceal();else resume();};
  foreground();
  for(const event of ['focus','online'])window.addEventListener(event,foreground);
  window.addEventListener('pageshow',pageShow);
  window.addEventListener('pagehide',conceal);
  document.addEventListener('visibilitychange',visibility);
  return()=>{
   mounted=false;
   request?.controller.abort();
   clearTimeout(timer);
   clearTimeout(deadline);
   recheck.current=()=>{};
   for(const event of ['focus','online'])window.removeEventListener(event,foreground);
   window.removeEventListener('pageshow',pageShow);
   window.removeEventListener('pagehide',conceal);
   document.removeEventListener('visibilitychange',visibility);
   document.documentElement.style.visibility='';
  };
 },[mountedOwnerId,native,requestVerification]);

 return <>
  <div ref={ownedPage} hidden={phase!=='active'} inert={phase!=='active'}>
   <DeviceSessionActive.Provider value={phase==='active'}>
   <OwnerSessionRecheck.Provider value={requestVerification}>
    <OwnerPageVerification.Provider value={phase==='active'}>{children}</OwnerPageVerification.Provider>
   </OwnerSessionRecheck.Provider>
   </DeviceSessionActive.Provider>
  </div>
  {authenticating&&<div hidden={phase!=='locked'} inert={phase!=='locked'} style={{visibility:'visible'}}>
   <LoginPage capability={capability} returnTo={returnTo} onResume={()=>{setAuthenticating(false);recheck.current('after-login');}}/>
  </div>}
  {phase!=='active'&&(phase!=='locked'||!authenticating)&&<main data-lifeos-surface="auth" className={s.lock} aria-live="polite" style={{visibility:'visible'}}><section>
   {phase==='checking'&&<h1>正在核对登录状态…</h1>}
   {phase==='unavailable'&&<><h1>暂时无法核对登录状态</h1><p>私人页面已隐藏，未发送的草稿仍保留在本页。</p><button type="button" onClick={()=>recheck.current('manual')}>重新核对</button></>}
   {phase==='locked'&&<><h1>登录已到期或需要重新验证</h1><p>重新登录后可继续编辑，未发送的草稿仍保留在本页。</p>
    <button type="button" onClick={()=>{setReturnTo(safeSessionReturn(location.pathname+location.search));setAuthenticating(true);}}>重新登录</button>
    <button type="button" onClick={()=>recheck.current('after-login')}>已完成登录，继续编辑</button>
   </>}
  </section></main>}
 </>;
}
