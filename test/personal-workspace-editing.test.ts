import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {dirname,resolve,extname} from 'node:path';
import {createRequire} from 'node:module';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import type {LifeOSWorkspaceProps} from '../src/ui-review/contract.ts';

// Compile local TSX like the recovery-panel tests; real components render without effects.
const nativeRequire=createRequire(import.meta.url),cache=new Map<string,unknown>();
function load(file:string):any {
 const path=resolve(file);if(path.endsWith('.json'))return JSON.parse(readFileSync(path,'utf8'));if(cache.has(path))return cache.get(path);
 const m={exports:{}};cache.set(path,m.exports);
 const code=ts.transpileModule(readFileSync(path,'utf8'),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new Function('require','module','exports',code)((name:string)=>{
  if(name==='./ai-settings')return {AISettings:()=>{throw Error('Private pages must not mount AISettings');}};
  if(name==='../import-preview')return {ImportPreviewPanel:()=>{throw Error('Private pages must not mount import preview');}};
  if(name.endsWith('.css'))return{__esModule:true,default:{}};
  if(!name.startsWith('.'))return nativeRequire(name);
  const base=resolve(dirname(path),name),target=extname(base)?base:[base+'.tsx',base+'.ts',base].find(existsSync);
  assert.ok(target,'local module '+name);return load(target);
 },m,m.exports);cache.set(path,m.exports);return m.exports;
}
const {LifeOSWorkspace}=load('src/ui-review/workspace.tsx');
const {PersonalRecordForm}=load('src/personal-candidate/record-form.tsx');
const {SourceSummary}=load('src/ui-review/source-summary.tsx');
const task={id:'11111111-1111-4111-8111-111111111111',revision:3,title:'Synthetic reminder',notes:'',status:'open' as const,dueOn:null,area:null,project:null,inInbox:null,sourceLabel:'Apple 提醒事项',sourceCapturedAt:'2026-10-25T03:00:00Z'};
function workspace(overrides:Partial<LifeOSWorkspaceProps>={}){
 const props:LifeOSWorkspaceProps={state:{status:'ready',data:{tasks:[task,{...task,id:'22222222-2222-4222-8222-222222222222',sourceCapturedAt:'2026-10-26T04:00:00Z'},{...task,id:'33333333-3333-4333-8333-333333333333',sourceLabel:'手工录入',sourceCapturedAt:null}],areas:[],projects:[],coverage:'complete',today:'2026-10-27',asOf:'2026-10-27T09:00:00Z'}},access:{authenticated:true,writable:true,loginAllowed:true,allowedTypes:['todo','journal','project','domain','topic']},initialPage:'tasks',initialView:'list',onOpenTask:()=>{},onCreateTask:()=>{},...overrides};
 return renderToStaticMarkup(React.createElement(LifeOSWorkspace,props));
}
test('task workspace stays focused on todos and preserves category creation on explicit legacy routes',()=>{
 const html=workspace();assert.doesNotMatch(html,/aria-label="待办分类视图"/);assert.doesNotMatch(html,/aria-label="需求池"/);
 assert.doesNotMatch(html,/管理项目与领域|新建 \/ 管理主题|href="\/personal\/edit\?type=(?:domain|project|topic)"/);
 assert.doesNotMatch(html,/<option[^>]*>[^<]*(?:示例|默认项目|默认领域)/);
 assert.match(workspace({initialPage:'areas'}),/href="\/personal\/edit\?type=domain"/);
 assert.match(workspace({initialPage:'projects'}),/href="\/personal\/edit\?type=project"/);
});
test('read-only and unverified workspace never expose category creation and label detail access honestly',()=>{
 for(const access of [{authenticated:true,writable:false,loginAllowed:true},{authenticated:null,writable:null,loginAllowed:null}]){
  const html=workspace({access});assert.doesNotMatch(html,/href="\/personal\/edit\?type=(?:domain|project|topic)"/);assert.doesNotMatch(html,/aria-label="(?:编辑待办|编辑标题)：/);
 }
});
test('source summary keeps total and original Apple timing semantics when rendered',()=>{
 const data={tasks:[task,{...task,id:'22222222-2222-4222-8222-222222222222',sourceCapturedAt:'2026-10-26T04:00:00Z'},{...task,id:'33333333-3333-4333-8333-333333333333',sourceLabel:'手工录入',sourceCapturedAt:null}],areas:[],projects:[],coverage:'complete',today:'2026-10-27',asOf:'2026-10-27T09:00:00Z'};
 const html=renderToStaticMarkup(React.createElement(SourceSummary,{data}));
 assert.match(html,/全部待办[\s\S]*3/);assert.match(html,/Apple 提醒事项[\s\S]*2/);assert.match(html,/手工录入[\s\S]*1/);assert.match(html,/2026-10-25T03:00:00Z/);assert.match(html,/2026-10-26T04:00:00Z/);assert.match(html,/2026-10-27T09:00:00Z/);assert.match(html,/非实时|不是实时/);assert.match(html,/不会.*(?:写回|反写).*Apple/);
 const partial=renderToStaticMarkup(React.createElement(SourceSummary,{data:{...data,tasks:[{...task,sourceCapturedAt:null}],coverage:'partial'}}));
 assert.match(partial,/全部待办[\s\S]*未知/);assert.match(partial,/Apple.*读取时间.*未提供|Apple.*读取.*未知/);
});
test('empty relationship form retains four statuses and only real writable category creation',()=>{
 const props={type:'todo',fields:{title:'Synthetic',text:'',date:'',status:'open'},setFields:()=>{},confirmed:false,setConfirmed:()=>{},options:{domain:[],project:[],topic:[]},allowedTypes:['todo','journal','project','domain','topic'],disabled:false,onSubmit:()=>{},onCancel:()=>{}};
 const html=renderToStaticMarkup(React.createElement(PersonalRecordForm,props));
 for(const status of ['open','in_progress','done','cancelled'])assert.match(html,new RegExp('<option value="'+status+'"'));
 for(const type of ['domain','project','topic'])assert.match(html,new RegExp('href="/personal/edit\\?type='+type+'"'));
 assert.match(html,/不关联/);assert.doesNotMatch(html,/<option value="[^\"]+">[^<]*(?:默认项目|默认领域)/);
 const closed=renderToStaticMarkup(React.createElement(PersonalRecordForm,{...props,disabled:true}));assert.doesNotMatch(closed,/href="\/personal\/edit\?type=/);
});

test('writable workspace hides category creation for restricted or unknown type capabilities',()=>{
 for(const allowedTypes of [undefined,['todo','journal'] as const]){
  const html=workspace({access:{authenticated:true,writable:true,loginAllowed:true,allowedTypes}});
  assert.doesNotMatch(html,/href="\/personal\/edit\?type=(?:domain|project|topic)"/);
 }
 const html=workspace({initialPage:'areas',access:{authenticated:true,writable:true,loginAllowed:true,allowedTypes:['todo','journal','domain']}});
 assert.match(html,/href="\/personal\/edit\?type=domain"/);assert.doesNotMatch(html,/href="\/personal\/edit\?type=(?:project|topic)"/);
});
test('enabled form does not offer category creation without verified type capabilities',()=>{
 const props={type:'todo',fields:{title:'Synthetic',text:'',date:'',status:'open'},setFields:()=>{},confirmed:false,setConfirmed:()=>{},options:{domain:[],project:[],topic:[]},disabled:false,onSubmit:()=>{},onCancel:()=>{}};
 for(const allowedTypes of [undefined,['todo','journal']]){
  const html=renderToStaticMarkup(React.createElement(PersonalRecordForm,{...props,allowedTypes}));
  assert.doesNotMatch(html,/href="\/personal\/edit\?type=(?:domain|project|topic)"/);
 }
});

test('settings keeps account actions in its own content page',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');
 const tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true,allowedTypes:['topic']},initialPage:'settings',onLogout:()=>{}});
 assert.ok(elements(tree,n=>n.type==='h1'&&n.props.children==='设置').length);
 assert.equal(elements(tree,n=>n.props.className==='lo-settings-dialog').length,0);
 assert.equal(elements(tree,n=>n.props['aria-label']==='退出登录').length,1);
});
test('topic management keeps its heading and drops the repeated breadcrumb label',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');
 const tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true,allowedTypes:['topic']},initialPage:'settings',initialSettingsPanel:'topics'});
 const breadcrumb=elements(tree,n=>n.type==='nav'&&n.props['aria-label']==='浏览位置')[0];
 assert.deepEqual(elements(breadcrumb,n=>n.props['aria-current']==='page').map(n=>n.props.children),['设置']);
 assert.equal(elements(tree,n=>n.type==='h2'&&n.props.children==='标签').length,1);
});
test('header logout delegates to the existing handler only after page guards allow departure',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');
 const access={authenticated:true,writable:true,loginAllowed:true};
 let logouts=0,allowSettings=false;
 const render=(overrides:Partial<LifeOSWorkspaceProps>={})=>LifeOSWorkspace({state:{status:'unknown'},access,onLogout:()=>{logouts++;},...overrides});
 const logout=(tree:any)=>elements(tree,n=>n.props['aria-label']==='退出登录');
 for(const flags of [{saving:true},{uncertain:true}])logout(render(flags))[0].props.onClick();
 const settings=render({initialPage:'settings',settingsCloseGuard:{current:()=>allowSettings}});
 const header=elements(settings,n=>n.type==='header')[0];
 assert.equal(logout(settings).length,1);
 assert.equal(logout(header)[0].props['data-workspace-nav'],true);
 logout(header)[0].props.onClick();
 const requirements=render({initialPage:'requirements'});
 elements(requirements,n=>n.type?.name==='RequirementsPage')[0].props.navigationGuard.current=()=>false;
 logout(requirements)[0].props.onClick();
 assert.equal(logouts,0);
 allowSettings=true;
 logout(header)[0].props.onClick();
 assert.equal(logouts,1);
 assert.equal(logout(render({access:{...access,authenticated:false}})).length,0);
});
test('unverified access starts without private requirements and confirmed logout clears classification',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');
 for(const authenticated of [null,false]){
  let classificationRenders=0;
  const tree=LifeOSWorkspace({state:{status:'forbidden',message:'已退出。'},access:{authenticated,writable:false,loginAllowed:true},initialPage:'requirements',
   initialModal:'classification',initialClassificationPlanId:'synthetic-plan',renderClassification:()=>{classificationRenders++;return null;}});
  assert.equal(elements(tree,n=>n.type?.name==='RequirementsPage').length,0);
  assert.equal(classificationRenders,authenticated===false?0:1);
 }
});
test('overview shows the daily sections and removes the old metrics and duplicate task status',()=>{
 const html=workspace({initialPage:'overview'});
 for(const label of ['未完待办','近期日程','最近思考'])assert.match(html,new RegExp('aria-label="'+label+'"'));
 assert.doesNotMatch(html,/aria-label="任务指标"|aria-label="生活维度"|<h2>任务状态<\/h2>/);
 const unknown=workspace({initialPage:'overview',state:{status:'unknown'}});
 assert.match(unknown,/未完待办暂不可用/);
});

test('private Header exposes a single appearance action before opening settings',()=>{
 for(const initialPage of ['overview','tasks','settings'] as const){
  const html=workspace({initialPage}),header=html.match(/<header\b[\s\S]*?<\/header>/)?.[0]??'';
  assert.equal((header.match(/data-slot="theme-toggle"/g)??[]).length,1);
  assert.match(header,/aria-label="切换到深色模式"/);
 }
});

test('personal navigation hides unfinished business and record management',()=>{
 for(const initialPage of ['overview','tasks','settings'] as const){
  const html=workspace({initialPage});
  assert.doesNotMatch(html,/href="\/personal\/(?:schedule|settings\/data|edit\?type=journal)"|更多业务|href="\/review\/admin/);
  if(initialPage==='settings'){assert.match(html,/aria-label="设置分类"/);assert.doesNotMatch(html,/aria-label="待办"/);}
  else assert.match(html,/aria-label="待办"/);
  assert.doesNotMatch(html,/aria-label="帮助"/);
 }
});
function rawComponent(file:string,snapshot:Record<number,unknown>={}){
 let at=0;const hooks={...React,useEffect:()=>{},useLayoutEffect:()=>{},useMemo:(fn:()=>unknown)=>fn(),useRef:(value:unknown)=>({current:value}),useState:(initial:unknown)=>{const i=at++;return [i in snapshot?snapshot[i]:typeof initial==='function'?(initial as Function)():initial,()=>{}];}};
 const m={exports:{} as any};new Function('require','module','exports',ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText)((name:string)=>{
  if(name==='../personal-candidate/privacy')return {...load('src/personal-candidate/privacy.tsx'),useOwnerPageVerification:()=>null};
  // Raw invocation has no assistant provider, so it cannot register a navigation callback.
  if(name==='../web-assistant/web-assistant')return {...load('src/web-assistant/web-assistant.tsx'),useWebAssistantTodoNavigation:()=>{}};
  if(name==='react')return hooks;if(name==='./owner-module-navigation')return {useOwnerModules:()=>({links:[],scope:null,path:''}),OwnerModuleLinks:()=>null};if(name==='./owner-release-notice')return {OwnerReleaseNotice:()=>null};if(name.endsWith('.css'))return {__esModule:true,default:{}};if(!name.startsWith('.'))return nativeRequire(name);const base=resolve(dirname(resolve(file)),name),target=extname(base)?base:[base+'.tsx',base+'.ts',base].find(existsSync);return load(target!);
 },m,m.exports);return m.exports;
}
function elements(node:any,match:(node:any)=>boolean):any[]{if(!node||typeof node!=='object')return [];if(Array.isArray(node))return node.flatMap(n=>elements(n,match));return [...(match(node)?[node]:[]),...elements(node.props?.children,match)];}
test('new personal document navigation is locked while a task save or unknown request is pending',()=>{
 for(const flags of [{saving:true},{uncertain:true}]){const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx'),tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true},...flags});assert.equal(typeof tree.props.onClickCapture,'function');let blocked=0;const target={closest:()=>({getAttribute:()=>'/personal/schedule'})};tree.props.onClickCapture({button:0,target,preventDefault:()=>blocked++,stopPropagation:()=>{}});assert.equal(blocked,1);}
});
test('standalone journal Header and appearance remain inside the original saving and uncertain navigation guard',()=>{
 for(const phase of ['saving','uncertain']){const {PersonalWorkspace}=rawComponent('src/personal-candidate/workspace.tsx',{3:{phase}}),tree=PersonalWorkspace({initialType:'journal',returnHref:'/personal'});assert.equal(tree.props['data-lifeos-surface'],'personal');assert.ok(elements(tree,n=>n.type?.name==='ThemeSwitch').length);assert.ok(elements(tree,n=>n.type==='a'&&n.props.href==='/personal').length);assert.equal(typeof tree.props.onClickCapture,'function');assert.ok(elements(tree,n=>n.type==='h1'&&n.props.children==='日记').length);assert.equal(elements(tree,n=>n.type?.name==='WorkbenchShell').length,0);}
});

test('all reused private business pages render only private navigation including nested empty states',()=>{
 const {privateNavigation,privateHrefs}=load('src/workbench/private-navigation.ts'),{BasicWorkspace}=load('src/workbench/draft-workspace.tsx'),{DomainPage}=load('src/workbench/domain.tsx');
 for(const module of privateNavigation){if(['overview','todos','inbox','settings','journal','database','ai-settings'].includes(module.id))continue;const basic=['records','search','schedule','finance','growth','articles','knowledge','health'].includes(module.id);const html=renderToStaticMarkup(React.createElement(basic?BasicWorkspace:DomainPage,basic?{module:module.id,homeHref:privateHrefs.overview,dataHref:privateHrefs.database,recordsHref:privateHrefs.records}:{module,settingsHref:privateHrefs.settings,surface:'personal'}));assert.doesNotMatch(html,/href="\/review\/admin/,module.id);assert.doesNotMatch(html,/本人账号和真实来源尚未接入|本人账号和服务未就绪/,module.id);assert.match(html,/未接入|尚未配置|尚未连接/,module.id);}
});
test('personal data settings acknowledge records and bounded export without mounting test import or claiming full backup',()=>{
 const {DataSettings,PersonalSettings}=load('src/workbench/settings.tsx');const html=renderToStaticMarkup(React.createElement(DataSettings,{surface:'personal',syntheticReview:true}));assert.match(html,/已有个人手工记录/);assert.match(html,/100/);assert.match(html,/不是完整备份/);assert.match(html,/恢复尚未/);assert.match(html,/href="\/personal\/edit\?type=journal"/);assert.doesNotMatch(html,/href="\/review\/admin|隔离评审数据库|个人数据未接入|未导入/);
 const settings=renderToStaticMarkup(React.createElement(PersonalSettings,{dataHref:'/personal/settings/data',aiHref:'/personal/settings/ai'}));assert.doesNotMatch(settings,/href="\/review\/admin/);
});

test('settings renders a dedicated page and its opener uses the departure guard',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');let captured=0,left=0;
 const tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true},initialPage:'tasks',initialModal:'settings',onBeforeSettingsChange:()=>{captured++;return true;},onBeforeNavigate:()=>{left++;return true;}});
 assert.ok(elements(tree,n=>n.type==='h1'&&n.props.children==='设置').length);
 assert.equal(elements(tree,n=>n.props.className==='lo-settings-dialog').length,0);
 assert.ok(elements(tree,n=>n.props['data-settings-page']!==undefined).length);
 const trigger=elements(tree,n=>n.props['aria-label']==='设置')[0];trigger.props.onClick({currentTarget:null});
 assert.equal(captured,0);assert.equal(left,1,'settings is an ordinary guarded page departure');
 assert.equal(elements(tree,n=>n.props['aria-label']==='待办').length,0);
 assert.equal(elements(tree,n=>n.type==='aside'&&elements(n,child=>child.props?.['aria-label']==='设置分类').length>0).length,1);
});

test('settings downloads preserve background drafts and departing links respect panel guard',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');let left=0,blocked=0;
 const tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true},initialModal:'settings',settingsCloseGuard:{current:()=>false},onBeforeNavigate:()=>{left++;return true;}});
 const click=(download:boolean)=>tree.props.onClickCapture({button:0,target:{closest:()=>({hasAttribute:(name:string)=>download&&name==='download',getAttribute:(name:string)=>name==='href'?'/api/platform/agent-skill':null})},preventDefault:()=>blocked++,stopPropagation:()=>{}});
 click(true);assert.equal(left,0,'downloading Skill does not leave the background');assert.equal(blocked,0);
 click(false);assert.equal(left,0,'pending settings panel guards before any destructive background leave');assert.equal(blocked,1);
});

test('requirement navigation guard also blocks departure to the standalone settings page',()=>{
 let departures=0,guards=0,overlays=0;const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');
 const tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true},initialPage:'requirements',onNavigatePage:()=>departures++,onBeforeSettingsChange:()=>{overlays++;return true;}});
 const page=elements(tree,n=>n.type?.name==='RequirementsPage')[0];assert.ok(page);page.props.navigationGuard.current=()=>{guards++;return false;};
 const nav=elements(tree,n=>n.props?.['aria-label']==='返回总览')[0];assert.equal(nav.props.onClick(),false);assert.equal(departures,0);assert.equal(guards,1);
 elements(tree,n=>n.props?.['aria-label']==='设置')[0].props.onClick({currentTarget:null});assert.equal(overlays,0);assert.equal(guards,2);
});

test('content-page history controls guard departures and retain the active editor before mouse blur',()=>{
 const {LifeOSWorkspace}=rawComponent('src/ui-review/workspace.tsx');let traversals=0,guards=0;
 const original=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{history:{back:()=>traversals++,forward:()=>traversals++}}});
 try{
  for(const flags of [{},{saving:true},{uncertain:true},{saving:true,syncUrl:true},{uncertain:true,syncUrl:true}]){
   const tree=LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:true,loginAllowed:true},initialPage:'requirements',contentPage:{title:'反馈 Inbox',content:null},onBeforeNavigate:()=>{guards++;return false;},...flags});
   for(const name of ['后退','前进']){const button=elements(tree,n=>n.props['aria-label']===name)[0];assert.equal(button.props['data-workspace-nav'],true);button.props.onClick();}
  }
  assert.equal(traversals,0);assert.equal(guards,2,'pending or uncertain history stays closed before the departure callback');
 }finally{if(original)Object.defineProperty(globalThis,'window',original);else Reflect.deleteProperty(globalThis,'window');}
});
