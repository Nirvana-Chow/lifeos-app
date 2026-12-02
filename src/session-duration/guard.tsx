'use client';
import {createContext,useContext,useEffect,useState,type ReactNode} from 'react';
import {checkDeviceSession,safeSessionReturn} from './client';
import s from './session.module.css';
const DeviceSessionActive=createContext(true);
export function useDeviceSessionActive(){return useContext(DeviceSessionActive);}
type GuardState={phase:'checking'|'active'|'unavailable'}|{phase:'locked';loginHref:string};
/** Keep children mounted while locked: unsent drafts stay in their original owner-bound state. */
export function DeviceSessionGuard({children}:{children:ReactNode}){
 const [state,setState]=useState<GuardState>({phase:'checking'});
 useEffect(()=>{
  const controller=new AbortController();
  let live=true,inFlight=false,timer:ReturnType<typeof setTimeout>|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
  function lock(){
   const loginHref='/login?reauthenticate=1&return_to='+encodeURIComponent(safeSessionReturn(window.location.pathname+window.location.search));
   setState(current=>current.phase==='locked'?current:{phase:'locked',loginHref});
  }
  async function check(){
   if(!live||inFlight||document.visibilityState==='hidden')return;
   inFlight=true;clearTimeout(timer);clearTimeout(deadline);
   try{
    const status=await checkDeviceSession(fetch,controller.signal);
    if(!live)return;
    if(status.kind==='locked'){lock();return;}
    setState({phase:status.kind});
    if(status.kind==='active')deadline=setTimeout(()=>{
     if(live){lock();void check();}
    },Math.max(0,Math.min(status.expiresAt-Date.now(),2147483647)));
   }finally{inFlight=false;if(live)timer=setTimeout(()=>void check(),60000);}
  }
  const focus=()=>{if(document.visibilityState!=='hidden')void check();};void check();window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus);
  return()=>{live=false;controller.abort();clearTimeout(timer);clearTimeout(deadline);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus);};
 },[]);
 function retry(){window.dispatchEvent(new Event('focus'));}
 const {phase}=state;
 return <><div hidden={phase!=='active'} inert={phase!=='active'}><DeviceSessionActive.Provider value={phase==='active'}>{children}</DeviceSessionActive.Provider></div>{phase!=='active'&&<main data-lifeos-surface="auth" className={s.lock} aria-live="polite"><section>
  {phase==='checking'&&<h1>正在核对登录状态…</h1>}
  {phase==='unavailable'&&<><h1>暂时无法核对登录状态</h1><p>私人页面已隐藏，未发送的草稿仍保留在本页。</p><button type="button" onClick={retry}>重新核对</button></>}
  {phase==='locked'&&<><h1>登录已到期或需要重新验证</h1><p>当前页面已锁定，未发送的草稿仍保留在本页。请在新标签页完成登录，再回到这里继续。</p><a href={state.loginHref} target="_blank" rel="noopener">重新登录</a><button type="button" onClick={retry}>已完成登录，继续编辑</button></>}
 </section></main>}</>;
}
