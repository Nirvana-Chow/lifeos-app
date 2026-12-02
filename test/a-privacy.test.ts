import test from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {readFileSync} from 'node:fs';
import {checkOwnerPageAccess} from '../src/session-duration/client.ts';
test('background and BFCache conceal without unmounting the editor; only fresh owner read reveals it',async()=>{
 let phase='active',setup:(()=>void)|undefined,replace='',respond!:(r:Response)=>void;const listeners:Record<string,()=>void>={};
 const document={visibilityState:'visible',documentElement:{style:{visibility:''}},addEventListener:(k:string,v:()=>void)=>listeners[k]=v,removeEventListener:()=>{}};
 const window={addEventListener:(k:string,v:()=>void)=>listeners[k]=v,removeEventListener:()=>{},location:{replace:(p:string)=>replace=p}};
 const retry={current:null};
 let managedScope:boolean|null=null;
 const react={useState:()=>[phase,(v:string)=>{phase=v;}],useEffect:(fn:()=>void)=>{setup=fn;},useRef:()=>retry,createContext:()=>({Provider:'provider'}),useContext:()=>managedScope};
 const jsx={jsx:(type:unknown,props:any)=>({type,props}),jsxs:(type:unknown,props:any)=>({type,props})},module={exports:{} as any};
 const code=ts.transpileModule(readFileSync('src/personal-candidate/privacy.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','module','exports','document','window','fetch',code)((p:string)=>p==='react'?react:p==='../session-duration/client'?{checkOwnerPageAccess}:jsx,module,module.exports,document,window,()=>new Promise<Response>(resolve=>{respond=resolve;}));
 const editor={stable:'unsent-editor'};
 for(const checked of [false,true]){
  managedScope=checked;
  assert.equal(module.exports.PrivacyBoundary({children:editor}),editor,'the containing guard owns verification');
 }
 managedScope=null;
 const render=()=>{const wrapper=module.exports.PrivacyBoundary({children:editor});return wrapper.type(wrapper.props);};
 render();setup!();document.visibilityState='hidden';listeners.visibilitychange();
 const hidden=render();assert.ok(Array.isArray(hidden.props.children),'private editor must remain mounted while concealed');assert.equal(hidden.props.children[0].props.children.props.children,editor);assert.equal(hidden.props.children[0].props.children.props.value,false);assert.equal(hidden.props.children[0].props.hidden,true);assert.equal(document.documentElement.style.visibility,'hidden');
 document.visibilityState='visible';listeners.visibilitychange();assert.equal(phase,'checking');
 respond(new Response(null,{status:503}));await new Promise(r=>setImmediate(r));
 assert.equal(phase,'unavailable');assert.equal(replace,'');
 const unavailable=render();
 assert.equal(unavailable.props.children[0].props.children.props.children,editor);
 assert.equal(unavailable.props.children[0].props.inert,true);
 assert.equal(unavailable.props.children[1].props.style.visibility,'visible');
 unavailable.props.children[1].props.children[1].props.onClick();
 respond(Response.json({ok:true}));await new Promise(r=>setImmediate(r));assert.equal(phase,'active');assert.equal(document.documentElement.style.visibility,'');
 listeners.pagehide();listeners.pageshow();respond(new Response(null,{status:401}));await new Promise(r=>setImmediate(r));assert.equal(phase,'checking');assert.equal(replace,'/login');
});

test('one owner check per foreground return, with a fresh explicit retry and cancellation on hide or unmount',async()=>{
 let phase='active',setup:()=>()=>void,redirect='',todoRefreshes=0;
 const listeners:Record<string,(event?:Event)=>void>={};
 const calls:Array<{signal:AbortSignal;resolve:(response:Response)=>void}>=[];
 const document={visibilityState:'visible',documentElement:{style:{visibility:''}},
  addEventListener:(name:string,listener:(event?:Event)=>void)=>{listeners[name]=listener;},removeEventListener:()=>{}};
 const window={location:{href:'https://fixture.invalid/personal?page=tasks',pathname:'/personal',replace:(path:string)=>{redirect=path;}},
  addEventListener:(name:string,listener:(event?:Event)=>void)=>{listeners[name]=listener;},removeEventListener:()=>{},
  dispatchEvent:(event:Event)=>{assert.equal(event.type,'lifeos:task-workspace-owner-rechecked');todoRefreshes++;}};
 const retry={current:null as (()=>void)|null};
 const react={useContext:()=>null,useState:()=>[phase,(value:string)=>{phase=value;}],useEffect:(effect:()=>()=>void)=>{setup=effect;},
  useRef:()=>retry,createContext:()=>({Provider:'provider'})};
 const jsx={jsx:(type:unknown,props:unknown)=>({type,props}),jsxs:()=>null},module={exports:{} as any};
 const code=ts.transpileModule(readFileSync('src/personal-candidate/privacy.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const imports:Record<string,unknown>={react,'react/jsx-runtime':jsx,'../session-duration/client':{checkOwnerPageAccess},
  './task-read-recovery':{taskWorkspaceOwnerRechecked:'lifeos:task-workspace-owner-rechecked'}};
 const request=(url:string,{signal}:RequestInit)=>new Promise<Response>(resolve=>{
  assert.equal(url,'/api/platform/status');assert.ok(signal);calls.push({signal,resolve});
 });
 new Function('require','module','exports','document','window','fetch',code)((name:string)=>imports[name],module,module.exports,document,window,request);
 const boundary=module.exports.PrivacyBoundary({children:'synthetic editor'});
 boundary.type(boundary.props);
 const cleanup=setup!();
 const background=()=>{document.visibilityState='hidden';listeners.visibilitychange();};
 const genuinePageShow=()=>listeners.pageshow(Object.assign(new Event('pageshow'),{persisted:true}));
 const requestedPageShow=()=>listeners.pageshow(new Event('pageshow'));
 const resume=()=>{document.visibilityState='visible';listeners.visibilitychange();genuinePageShow();};
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 background();resume();
 assert.equal(calls.length,1,'a paired visibilitychange and pageshow must share one current check');
 calls[0].resolve(Response.json({ok:true}));await settle();
 assert.equal(phase,'active');assert.equal(todoRefreshes,0);
 genuinePageShow();assert.equal(calls.length,1,'a late duplicate does not start a second check');
 requestedPageShow();assert.equal(calls.length,2,'an explicit record recheck still runs after the foreground check');
 calls[1].resolve(Response.json({ok:true}));await settle();
 assert.equal(phase,'active');assert.equal(todoRefreshes,0,'a record-triggered recheck does not refresh Todo');

 background();resume();assert.equal(calls.length,3);
 requestedPageShow();assert.equal(calls[2].signal.aborted,true,'record recheck must supersede the in-flight check');
 assert.equal(calls.length,4);
 background();assert.equal(calls[3].signal.aborted,true);
 resume();assert.equal(calls.length,5);
 calls[2].resolve(Response.json({ok:true}));calls[3].resolve(Response.json({ok:true}));await settle();
 assert.equal(phase,'checking','old success cannot reveal current records');
 calls[4].resolve(new Response(null,{status:429}));await settle();assert.equal(phase,'unavailable');assert.equal(todoRefreshes,0);
 assert.equal(document.documentElement.style.visibility,'hidden');
 retry.current!();assert.equal(calls.length,6);
 calls[5].resolve(Response.json({ok:true}));await settle();assert.equal(phase,'active');assert.equal(todoRefreshes,1);

 background();resume();assert.equal(calls.length,7);
 calls[6].resolve(new Response(null,{status:403}));await settle();assert.equal(redirect,'/login');assert.equal(phase,'checking');
 assert.equal(document.documentElement.style.visibility,'hidden');
 background();resume();assert.equal(calls.length,8);
 cleanup();assert.equal(calls[7].signal.aborted,true);assert.equal(retry.current,null);
 calls[7].resolve(Response.json({ok:true}));await settle();assert.equal(phase,'checking','unmounted reads cannot reveal records');
});
