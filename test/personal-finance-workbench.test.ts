import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import * as client from '../src/personal-finance/client.ts';
import {projectAccountFlow} from '../src/personal-finance/account-flow-model.ts';
import * as domain from '../src/personal-finance/domain.ts';
import {PersonalFinanceService} from '../src/personal-finance/service.ts';
import {handlePersonalFinance} from '../src/personal-finance/http.ts';
import {MemoryPort} from './helpers/platform.ts';
import type {FinanceDraft} from '../src/platform/domain.ts';

type Node={type:unknown;props:Record<string,any>};
function find(node:any,predicate:(node:Node)=>boolean):Node|undefined{if(!node||typeof node!=='object')return;if(Array.isArray(node)){for(const child of node){const result=find(child,predicate);if(result)return result;}return;}return predicate(node)?node:find(node.props?.children,predicate);}
function text(node:any):string{if(node==null||typeof node==='boolean')return'';if(Array.isArray(node))return node.map(text).join('');if(typeof node!=='object')return String(node);return String(node.props?.value??'')+text(node.props?.children);}
const settle=async()=>{for(let index=0;index<15;index++)await new Promise<void>(resolve=>setImmediate(resolve));};
const flowModule={exports:{} as {AccountFlowDiagram:(props:Node['props'])=>Node}};
const flowJsx=(type:unknown,props:Node['props'])=>({type,props});
const flowImports:Record<string,unknown>={
 react:{useState:(initial:unknown)=>[initial],useMemo:(compute:()=>unknown)=>compute()},
 'react/jsx-runtime':{jsx:flowJsx,jsxs:flowJsx,Fragment:'fragment'},
 '../ui-review/ui/button':{Button:'button'},'./domain':domain,'./account-flow-model':{projectAccountFlow},
 './recorded-flow':{RecordedFlowDiagram:'recorded-flow'},'./workbench.module.css':{default:{}},
};
const flowCode=ts.transpileModule(readFileSync(new URL('../src/personal-finance/account-flow.tsx',import.meta.url),'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022},
}).outputText;
new Function('require','module','exports',flowCode)((key:string)=>flowImports[key],flowModule,flowModule.exports);
function recordedChart(tree:Node){
 const flow=find(tree,node=>node.type==='account-flow');
 return flow&&find(flowModule.exports.AccountFlowDiagram(flow.props),node=>node.type==='recorded-flow');
}
function fixture(){
 const repo=new MemoryPort();repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));
 let owner='finance-ui-fixture-owner',lost=false,failReadback=false,forcedRejection:{status:number;code:string}|null=null,fixtureKey=0,detailGate:Promise<void>|null=null,releaseDetail=()=>{},statusGate:Promise<void>|null=null,releaseStatus=()=>{};const spaceId='finance-ui-fixture-space',baseURL='https://finance.example.test',writes:{key:string;body:any}[]=[],values=new Map<string,string>();
 let finalStatusBody:{started:()=>void;released:Promise<void>}|null=null;
 function holdFinalStatusBody(){
  let started!:()=>void,release!:()=>void;
  const reading=new Promise<void>(resolve=>{started=resolve;}),released=new Promise<void>(resolve=>{release=resolve;});
  finalStatusBody={started,released};
  return{reading,release};
 }
 const store={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
 const fetcher=(async(input:RequestInfo|URL,init:RequestInit={})=>{
  const headers={host:'finance.example.test',origin:baseURL,...Object.fromEntries(new Headers(init.headers))},service=new PersonalFinanceService(repo,{ownerId:owner,spaceId,enabled:true,writable:true});
  if(init.method)writes.push({key:new Headers(init.headers).get('idempotency-key')!,body:JSON.parse(String(init.body))});
  if(init.method&&forcedRejection)return Response.json({error:{code:forcedRejection.code,message:'Explicit synthetic rejection'}},{status:forcedRejection.status});
  if(!init.method&&failReadback&&/\/[a-f0-9-]{36}$/.test(String(input)))return Response.json({error:{code:'UNAVAILABLE',message:'Explicit synthetic unavailable readback'}},{status:503});
  let response:Response;try{response=(await handlePersonalFinance(new Request(baseURL+String(input),{...init,headers}),{ownerId:owner,baseURL,service,assertOwner:async()=>{},guard:async()=>{}}))!;}catch(error:any){return Response.json({error:{code:error.code,message:error.message}},{status:error.status??503});}
  if(!init.method&&/\/[a-f0-9-]{36}$/.test(String(input))&&detailGate)await detailGate;
  if(!init.method&&String(input).endsWith('/finance/status')&&statusGate)await statusGate;
  if(!init.method&&String(input).endsWith('/finance/status')&&writes.length>0&&finalStatusBody){
   const gate=finalStatusBody,readBody=response.json.bind(response);finalStatusBody=null;
   response.json=async()=>{gate.started();await gate.released;return readBody();};
  }
  if(init.method&&lost){lost=false;throw Error('synthetic committed response lost');}return response;
 }) as typeof fetch;
 const service=()=>new PersonalFinanceService(repo,{ownerId:owner,spaceId,enabled:true,writable:true});
 return{repo,writes,values,store,fetcher,holdFinalStatusBody,lose(){lost=true;},failReadback(){failReadback=true;},reject(status:number,code:string){forcedRejection={status,code};},holdDetail(){detailGate=new Promise<void>(resolve=>{releaseDetail=resolve;});},releaseDetail(){detailGate=null;releaseDetail();},holdStatus(){statusGate=new Promise<void>(resolve=>{releaseStatus=resolve;});},releaseStatus(){statusGate=null;releaseStatus();},switchOwner(){owner='finance-ui-new-owner';},async seed(fields:Partial<FinanceDraft>={}){return service().create(owner,{spaceId,confirmed:true,fields:{kind:'expense',amountMinor:8000,currency:'CNY',occurredOn:'2030-11-05',category:null,fromAccountRef:null,toAccountRef:null,originalEntryId:null,notes:'Explicit seeded finance fixture',...fields}},'finance-ui-seed-'+ ++fixtureKey);},async change(id:string,fields:Partial<FinanceDraft>){const row=repo.rows.get(id)!;return service().update(owner,id,{spaceId,confirmed:true,fields:{...row.draft,...fields},expectedRevision:row.revision},'finance-ui-change-'+ ++fixtureKey);},async remoteEdit(){const row=[...repo.rows.values()][0];await service().update(owner,row.id,{spaceId,confirmed:true,fields:{...row.draft,notes:'Remote revision'},expectedRevision:row.revision},'finance-ui-remote-edit');}};
}
/** Real component, client, validation and transactional service; React/DOM and ReUI rendering are ports. */
function harness(f:ReturnType<typeof fixture>,ownerVerification:{active:boolean}|null=null){
 let cursor=0,changed=false,tree:any,tableOptions:any;const values:any[]=[],effects=new Map<number,{run:()=>void|(()=>void);deps:any[];cleanup?:()=>void;pending:boolean}>(),listeners=new Map<string,Set<Function>>();
 const same=(a:any[],b:any[])=>a.length===b.length&&a.every((value,index)=>Object.is(value,b[index]));
 const react={useState(initial:any){const index=cursor++;if(!(index in values))values[index]=typeof initial==='function'?initial():initial;return[values[index],(next:any)=>{const value=typeof next==='function'?next(values[index]):next;if(!Object.is(value,values[index])){values[index]=value;changed=true;}}];},useRef(initial:any){return values[cursor]??(values[cursor++]={current:initial});},useMemo(fn:()=>unknown,deps:any[]){const index=cursor++;if(!values[index]||!same(values[index].deps,deps))values[index]={value:fn(),deps};return values[index].value;},useEffect(run:()=>void|(()=>void),deps:any[]){const index=cursor++,old=effects.get(index);if(!old||!same(old.deps,deps))effects.set(index,{run,deps,cleanup:old?.cleanup,pending:true});}};
 // A ref occupies its slot on every render, including after initialization.
 react.useRef=(initial:any)=>{const index=cursor++;return values[index]??(values[index]={current:initial});};
 const listen={addEventListener(name:string,fn:Function){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name)!.add(fn);},removeEventListener(name:string,fn:Function){listeners.get(name)?.delete(fn);}};
 const window={...listen,confirm:()=>false,matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})},document={...listen,visibilityState:'visible'};
 const jsx={jsx:(type:unknown,props:any)=>({type,props}),jsxs:(type:unknown,props:any)=>({type,props}),Fragment:'fragment'},module={exports:{} as any};
 const imports:Record<string,unknown>={'react/jsx-runtime':jsx,react:{...react,useLayoutEffect:react.useEffect},'../personal-candidate/privacy':{useOwnerPageVerification:()=>ownerVerification?.active??null},'@tanstack/react-table':{useTable:(options:any)=>{tableOptions=options;return{};}},'../ui-review/reui/data-grid':{DataGrid:'grid',DataGridContainer:'grid-container',dataGridFeatures:{}},'../ui-review/reui/data-grid-table-virtual':{DataGridTableVirtual:'virtual'},'../ui-review/ui/button':{Button:'button'},'../ui-review/ui/dialog':{Dialog:'dialog',DialogContent:'dialog-content',DialogTitle:'h2',DialogDescription:'p'},'./domain':domain,'./account-flow':{AccountFlowDiagram:'account-flow'},'./client':client,'./workbench.module.css':{default:{}}};
 const code=ts.transpileModule(readFileSync(new URL('../src/personal-finance/workbench.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','module','exports','window','document','fetch','sessionStorage',code)((key:string)=>{assert.ok(key in imports,'unexpected import '+key);return imports[key];},module,module.exports,window,document,f.fetcher,f.store);
 const guard:{current:(()=>boolean)|null}={current:null};
 function render(){for(let index=0;index<12;index++){cursor=0;changed=false;tree=module.exports.PersonalFinanceWorkbench({navigationGuard:guard});for(const effect of effects.values())if(effect.pending){effect.pending=false;effect.cleanup?.();effect.cleanup=effect.run()||undefined;}if(!changed)return tree;}throw Error('finance render loop');}
 return{render,guard,button(label:string){const button=find(render(),node=>node.type==='button'&&text(node)===label);assert.ok(button,'missing button '+label);return button;},input(label:string){const tree=render(),form=find(tree,node=>node.type==='form'),node=find(form??tree,node=>node.type==='label'&&Array.isArray(node.props.children)&&node.props.children[0]===label);assert.ok(node,'missing label '+label);const input=find(node,child=>['input','select','textarea'].includes(String(child.type)));assert.ok(input);return input;},row(){const column=tableOptions.columns.find((column:any)=>column.id==='notes');return column.cell({row:{original:tableOptions.data[0]}}) as Node;},hide(){document.visibilityState='hidden';for(const fn of listeners.get('visibilitychange')??[])fn();return render();},show(){document.visibilityState='visible';for(const fn of listeners.get('visibilitychange')??[])fn();return render();},dispose(){for(const effect of effects.values())effect.cleanup?.();}};
}
async function start(h:ReturnType<typeof harness>){h.render();await settle();return h.render();}
async function enter(h:ReturnType<typeof harness>,amount='29.01'){h.button('记一笔').props.onClick();h.input('金额（元 · CNY）').props.onChange({target:{value:amount}});h.input('摘要 / 备注').props.onChange({target:{value:'Private finance fixture'}});h.render();}
test('finance empty state records exact cents and reopens the separately read record/history through its real component',async()=>{
 const f=fixture(),h=harness(f);try{assert.match(text(await start(h)),/还没有个人流水/);await enter(h);assert.equal(h.guard.current?.(),false);find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();const saved=h.render();assert.match(text(saved),/流水已保存并独立读回/);assert.equal(f.repo.rows.size,1);assert.equal(f.writes[0].body.fields.amountMinor,2901);
 h.row().props.onClick();await settle();assert.equal(h.input('金额（元 · CNY）').props.value,'29.01');assert.match(text(h.render()),/已读回全部版本/);assert.match(text(h.render()),/版本 1/);
 }finally{h.dispose();}
});
test('finance uncertain save keeps input locked and retries only the same key before refreshing the real list',async()=>{
 const f=fixture(),h=harness(f);try{await start(h);await enter(h);f.lose();find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.match(text(h.render()),/有一笔保存等待确认/);assert.equal(h.guard.current?.(),false);assert.equal(f.repo.rows.size,1);
 h.button('重试原请求').props.onClick();await settle();assert.equal(f.writes.length,2);assert.deepEqual(f.writes[1],f.writes[0]);assert.equal(f.repo.rows.size,1);assert.equal(f.values.size,0);assert.match(text(h.render()),/流水已保存并独立读回/);
 }finally{h.dispose();}
});
test('finance owner recheck cancels an old save before dispatch and retains the frozen request',async()=>{
 const f=fixture(),verification={active:true},h=harness(f,verification);
 try{
  await start(h);await enter(h);f.holdStatus();
  find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});
  await settle();
  const original=[...f.values.values()][0];assert.ok(original);assert.equal(f.writes.length,0);
  verification.active=false;
  const hidden=h.render();assert.doesNotMatch(text(hidden),/Private finance fixture/);
  const modal=find(hidden,node=>node.type==='dialog');assert.equal(modal?.props.open,false);
  f.releaseStatus();await settle();assert.equal(f.writes.length,0);
  assert.equal([...f.values.values()][0],original);
  verification.active=true;await start(h);
  const form=find(h.render(),node=>node.type==='form');
  assert.ok(form);assert.match(text(form),/Private finance fixture/);
  const retry=find(form,node=>node.type==='button'&&text(node)==='重试原请求');
  assert.ok(retry);retry.props.onClick();await settle();
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].key,JSON.parse(original).command.key);
  assert.equal(f.repo.rows.size,1);assert.equal(f.values.size,0);
 }finally{h.dispose();}
});
test('finance lock during final status JSON keeps the exact committed command for recovery',{timeout:3000},async()=>{
 const f=fixture(),verification={active:true},h=harness(f,verification);
 try{
  await start(h);await enter(h);const finalStatusBody=f.holdFinalStatusBody();
  find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});
  await finalStatusBody.reading;
  try{
   assert.equal(f.repo.rows.size,1);assert.equal(f.writes.length,1);
   const original=[...f.values.values()][0];assert.ok(original);
   verification.active=false;
   const hidden=h.render();assert.equal(find(hidden,node=>node.type==='dialog')?.props.open,false);
   finalStatusBody.release();await settle();
   assert.ok([...f.values.values()][0]===original,'the committed request must survive a locked owner page');
   verification.active=true;await start(h);
   const form=find(h.render(),node=>node.type==='form');assert.ok(form);
   const retry=find(form,node=>node.type==='button'&&text(node)==='重试原请求');assert.ok(retry);
   assert.ok(!find(form,node=>node.type==='button'&&text(node)==='保存流水'));
   retry.props.onClick();await settle();
   assert.equal(f.writes.length,2);assert.deepEqual(f.writes[1],f.writes[0]);
   assert.equal(f.repo.rows.size,1);assert.equal(f.values.size,0);
  }finally{finalStatusBody.release();}
 }finally{h.dispose();}
});
test('finance conceals dirty input while hidden and drops it after current owner changes',async()=>{
 const f=fixture(),h=harness(f);try{await start(h);await enter(h);assert.match(text(h.render()),/Private finance fixture/);assert.doesNotMatch(text(h.hide()),/Private finance fixture/);f.switchOwner();h.show();await settle();assert.doesNotMatch(text(h.render()),/Private finance fixture/);assert.match(text(h.render()),/还没有个人流水/);assert.equal(f.writes.length,0);
 }finally{h.dispose();}
});
test('finance stale CAS retains input and requires explicit read-and-recheck before writing the latest revision',async()=>{
 const f=fixture(),h=harness(f);try{await start(h);await enter(h);find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();h.render();h.row().props.onClick();await settle();h.input('摘要 / 备注').props.onChange({target:{value:'Local finance edit'}});h.render();await f.remoteEdit();find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.equal(f.writes.at(-1)!.body.expectedRevision,1);assert.match(text(h.render()),/Local finance edit/);
 h.button('读取最新版本，保留输入').props.onClick();await settle();assert.equal(h.input('摘要 / 备注').props.value,'Local finance edit');find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.equal(f.writes.at(-1)!.body.expectedRevision,2);assert.equal([...f.repo.rows.values()][0].revision,3);
 }finally{h.dispose();}
});
test('finance hidden detail read cannot leave the freshly verified view permanently busy',async()=>{
 const f=fixture(),h=harness(f);try{await start(h);await enter(h);find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();h.render();f.holdDetail();h.row().props.onClick();await settle();h.hide();h.show();await settle();f.releaseDetail();await settle();assert.equal(h.button('记一笔').props.disabled,false);assert.equal(h.button('刷新').props.disabled,false);
 }finally{f.releaseDetail();h.dispose();}
});
async function rejectStaleRefund(f:ReturnType<typeof fixture>,h:ReturnType<typeof harness>){const original=await f.seed();await start(h);await enter(h);h.input('流水类型').props.onChange({target:{value:'refund'}});h.input('关联原支出').props.onChange({target:{value:original.entry.id}});await f.change(original.entry.id,{kind:'income'});find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();return original.entry.id;}
test('a definite refund-source rejection resumes editable preserved input and a corrected save gets a new key',async()=>{
 const f=fixture(),h=harness(f);try{await rejectStaleRefund(f,h);assert.equal(f.repo.rows.size,1);assert.match(text(h.render()),/退款需要关联同币种支出/);h.button('继续编辑').props.onClick();await settle();assert.equal(find(h.render(),node=>node.type==='fieldset')!.props.disabled,false);assert.equal(h.input('摘要 / 备注').props.value,'Private finance fixture');assert.equal(h.input('金额（元 · CNY）').props.value,'29.01');assert.equal(f.values.size,0);
 h.input('流水类型').props.onChange({target:{value:'expense'}});find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.equal(f.repo.rows.size,2);assert.equal(f.writes.length,2);assert.notEqual(f.writes[0].key,f.writes[1].key);assert.match(text(h.render()),/流水已保存并独立读回/);
 }finally{h.dispose();}
});
test('a definite rejected create can be abandoned after recovery without disabling the workspace',async()=>{
 const f=fixture(),first=harness(f);let h=first;try{await rejectStaleRefund(f,h);h.dispose();h=harness(f);await start(h);h.button('放弃本次保存').props.onClick();await settle();assert.equal(find(h.render(),node=>node.type==='form'),undefined);assert.equal(h.button('刷新').props.disabled,false);assert.equal(h.button('记一笔').props.disabled,false);assert.equal(f.values.size,0);assert.equal(f.repo.rows.size,1);assert.equal(f.writes.length,1);
 }finally{h.dispose();}
});
test('a definite linked-refund rejection permits explicit latest-version editing while keeping the rejected inputs',async()=>{
 const f=fixture(),h=harness(f);try{const original=await f.seed();await start(h);h.row().props.onClick();await settle();h.input('流水类型').props.onChange({target:{value:'income'}});h.input('摘要 / 备注').props.onChange({target:{value:'Preserve rejected edit'}});await f.seed({kind:'refund',originalEntryId:original.entry.id});find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.match(text(h.render()),/已有退款关联此支出/);h.button('读取最新版本，保留输入').props.onClick();await settle();assert.equal(h.input('流水类型').props.value,'income');assert.equal(h.input('摘要 / 备注').props.value,'Preserve rejected edit');assert.equal(find(h.render(),node=>node.type==='fieldset')!.props.disabled,false);
 h.input('流水类型').props.onChange({target:{value:'expense'}});find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.equal(f.repo.rows.get(original.entry.id)!.revision,2);assert.notEqual(f.writes[0].key,f.writes[1].key);
 }finally{h.dispose();}
});
test('failed GET readback followed by a definite 4xx never exposes edit or discard or replaces the original command',async()=>{
 const f=fixture();let h=harness(f);try{await start(h);await enter(h);f.failReadback();find(h.render(),node=>node.type==='form')!.props.onSubmit({preventDefault(){}});await settle();assert.equal(f.repo.rows.size,1);const retained=[...f.values.values()][0];h.dispose();h=harness(f);await start(h);f.reject(400,'INVALID_REFUND_SOURCE');h.button('重试原请求').props.onClick();await settle();assert.equal(find(h.render(),node=>node.type==='button'&&text(node)==='继续编辑'),undefined);assert.equal(find(h.render(),node=>node.type==='button'&&text(node)==='放弃本次保存'),undefined);assert.equal(find(h.render(),node=>node.type==='fieldset')!.props.disabled,true);assert.deepEqual(f.writes[1],f.writes[0]);assert.equal([...f.values.values()][0],retained);assert.equal(h.button('记一笔').props.disabled,true);
 }finally{h.dispose();}
});

test('filtering the ledger cannot replace the authorized snapshot powering the chart', async () => {
 const f=fixture(),h=harness(f);
 try{
  await f.seed({kind:'income',amountMinor:10000,notes:'synthetic income'});
  await f.seed({amountMinor:2901,notes:'synthetic expense'});
  const tree=await start(h);
  const search=find(tree,node=>node.type==='input'&&node.props.placeholder==='摘要、分类或账户');
  assert.ok(search);
  search.props.onChange({target:{value:'synthetic income'}});
  const chart=recordedChart(h.render());
  assert.ok(chart);
  assert.equal(chart.props.netExpense,2901n);
  assert.equal(chart.props.difference,7099n);
 }finally{h.dispose();}
});

test('verified repayments keep their own exact total alongside the income and net expense chart', async () => {
 const f=fixture(),h=harness(f);
 const repayments=(tree:Node)=>find(tree,node=>node.props['aria-label']==='还款');
 try{
  await f.seed({kind:'income',amountMinor:10000,notes:'synthetic income'});
  const expense=await f.seed({amountMinor:2901});
  await f.seed({kind:'refund',amountMinor:101,originalEntryId:expense.entry.id});
  await f.seed({kind:'transfer',amountMinor:2000,fromAccountRef:'cash',toAccountRef:'savings'});
  assert.match(text(repayments(await start(h))),/已读取流水中暂无还款/);

  await f.seed({kind:'repayment',amountMinor:1234,fromAccountRef:'cash',toAccountRef:'card'});
  await f.seed({kind:'repayment',amountMinor:1,fromAccountRef:'cash',toAccountRef:'card'});
  h.button('刷新').props.onClick();
  await settle();
  const search=find(h.render(),node=>node.type==='input'&&node.props.placeholder==='摘要、分类或账户');
  assert.ok(search);
  search.props.onChange({target:{value:'synthetic income'}});
  const tree=h.render(),chart=recordedChart(tree);
  assert.equal(text(find(repayments(tree),node=>node.type==='p')),'已记录 2 笔 · 合计 CNY 12.35');
  assert.ok(chart);
  assert.equal(chart.props.income,10000n);
  assert.equal(chart.props.netExpense,2800n);
  assert.equal(chart.props.difference,7200n);
  assert.equal(repayments(h.hide()),undefined);
 }finally{h.dispose();}
});

test('repayment review reads exact account matches and restores the prior ledger filters', async () => {
 const f=fixture(),h=harness(f);
 try{
  const expense=await f.seed({amountMinor:2901});
  await f.seed({kind:'refund',amountMinor:101,originalEntryId:expense.entry.id,notes:'Synthetic refund'});
  await f.seed({kind:'transfer',fromAccountRef:'cash',toAccountRef:'savings'});
  const initial=await start(h);
  assert.equal(find(initial,node=>node.type==='button'&&text(node)==='查看还款流水'),undefined);

  const sent=await f.seed({kind:'repayment',amountMinor:1234,fromAccountRef:'card',toAccountRef:'cash',notes:'synthetic sending card'});
  const received=await f.seed({kind:'repayment',amountMinor:51,fromAccountRef:'cash',toAccountRef:'card',notes:'synthetic receiving card'});
  await f.seed({kind:'repayment',amountMinor:7,fromAccountRef:'cash',toAccountRef:'card-extra',notes:'synthetic different account'});
  h.button('刷新').props.onClick();
  await settle();
  h.input('搜索').props.onChange({target:{value:'Synthetic refund'}});
  h.input('流水类型').props.onChange({target:{value:'refund'}});
  h.button('账户与分类').props.onClick();
  h.button('查看还款流水').props.onClick();
  assert.match(text(h.render()),/显示 3 条还款流水/);
  h.input('还款账户引用').props.onChange({target:{value:'card'}});
  const filtered=h.render();
  assert.match(text(filtered),/显示 2 条还款流水/);
  assert.match(text(filtered),/合计 CNY 12\.92/);
  assert.equal(recordedChart(filtered)?.props.netExpense,2800n);
  assert.match(text(find(filtered,node=>node.props['aria-label']==='已读取流水汇总')),/已记录退款¥ 1\.011 笔/);
  h.row().props.onClick();
  await settle();
  assert.match(h.input('摘要 / 备注').props.value,/synthetic (sending|receiving) card/);
  h.button('关闭').props.onClick();
  assert.equal(h.input('还款账户引用').props.value,'card');
  h.button('返回原视图').props.onClick();
  assert.equal(h.button('账户与分类').props['aria-pressed'],true);
  h.button('流水').props.onClick();
  assert.equal(h.input('搜索').props.value,'Synthetic refund');
  assert.equal(h.input('流水类型').props.value,'refund');
  assert.match(text(h.render()),/显示 1 条流水/);

  h.button('查看还款流水').props.onClick();
  h.input('还款账户引用').props.onChange({target:{value:'card'}});
  await f.change(sent.entry.id,{fromAccountRef:'replacement-card'});
  await f.change(received.entry.id,{toAccountRef:'replacement-card'});
  h.button('刷新').props.onClick();
  await settle();
  assert.match(text(h.render()),/当前账户暂无可回看的还款流水/);
  assert.match(text(h.render()),/合计 CNY 12\.92/);
  assert.deepEqual(f.writes,[]);
 }finally{h.dispose();}
});

test('account review conceals old results and clears its selection when the verified owner changes', async () => {
 const f=fixture(),h=harness(f);
 try{
  await f.seed({kind:'repayment',fromAccountRef:'old-card',toAccountRef:'old-cash'});
  await start(h);
  h.button('查看还款流水').props.onClick();
  h.input('还款账户引用').props.onChange({target:{value:'old-card'}});
  assert.doesNotMatch(text(h.hide()),/old-card|返回原视图/);
  f.switchOwner();
  await f.seed({amountMinor:99});
  h.show();
  await settle();
  assert.doesNotMatch(text(h.render()),/old-card|查看还款流水|返回原视图/);
  assert.match(text(h.render()),/已读取流水中暂无还款/);
 }finally{h.dispose();}
});

test('recorded cash flow keeps the full proportional nodes inside the viewport', () => {
 const module={exports:{} as {RecordedFlowDiagram:(input:{income:bigint;netExpense:bigint;difference:bigint})=>Node}};
 const jsx=(type:unknown,props:Node['props'])=>({type,props});
 const code=ts.transpileModule(readFileSync(new URL('../src/personal-finance/recorded-flow.tsx',import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022},
 }).outputText;
 const imports:Record<string,unknown>={'react':{useId:()=>':flow:'},'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},'./domain':domain};
 new Function('require','module','exports',code)((key:string)=>imports[key],module,module.exports);
 for(const netExpense of [0n,1n,5000n,9000n,10000n,10001n,20000n]){
  const income=10000n;
  const diagram=module.exports.RecordedFlowDiagram({income,netExpense,difference:income-netExpense});
  const height=Number(diagram.props.viewBox.split(' ')[3]);
  for(const label of ['income','net-expense','recorded-surplus','recorded-deficit']){
   const node=find(diagram,n=>n.props['data-flow-node']===label||n.props['data-flow-gap']===label);
   if(node)assert.ok(node.props.y>=0&&node.props.y+node.props.height<=height,
    `${label} must fit for net expense ${netExpense}: ${node.props.y} + ${node.props.height} within ${height}`);
  }
 }
});

test('account flow links the exact snapshot record and disappears when readiness is lost', async () => {
 const f=fixture(),h=harness(f);
 const transfer=await f.seed({kind:'transfer',fromAccountRef:'cash',toAccountRef:'bank',notes:'Synthetic chart target'});
 const sameAmount=await f.seed({kind:'transfer',fromAccountRef:'cash',toAccountRef:'bank',notes:'Same date and amount'});
 const reverse=await f.seed({kind:'transfer',fromAccountRef:'bank',toAccountRef:'cash'});
 await f.seed({kind:'transfer',fromAccountRef:'cash',toAccountRef:'savings',occurredOn:'2030-11-04'});
 await f.seed({kind:'repayment',fromAccountRef:'bank',toAccountRef:'card'});
 const expense=await f.seed({fromAccountRef:'wallet',amountMinor:2901});
 await f.seed({kind:'refund',originalEntryId:expense.entry.id,amountMinor:101});
 const chart=(tree:Node)=>find(tree,node=>node.type==='account-flow');
 try {
  const ready=chart(await start(h));
  assert.ok(ready);
  const {snapshot}=ready.props;
  const day=projectAccountFlow(snapshot,'2030-11-05','2030-11-05');
  assert.equal(day.currency,'CNY');
  assert.equal(day.count,3);
  assert.equal(day.totalMinor,24000n);
  const outbound=day.edges.find(edge=>edge.from==='cash');
  assert.equal(outbound?.to,'bank');
  assert.equal(outbound?.amountMinor,16000n);
  assert.deepEqual(new Set(outbound?.entries.map(entry=>entry.id)),new Set([transfer.entry.id,sameAmount.entry.id]));
  assert.equal(day.edges.find(edge=>edge.from==='bank')?.entries[0].id,reverse.entry.id);
  assert.deepEqual(day.isolatedAccounts,['card','wallet']);
  assert.equal(snapshot.summary.netExpenseMinor,'2800');
  assert.equal(projectAccountFlow(snapshot,'2030-11-04','2030-11-04').edges[0].to,'savings');
  assert.equal(projectAccountFlow(snapshot,'2030-11-05','2030-11-04').count,0);
  assert.equal(projectAccountFlow({...snapshot,accounts:[{reference:'cash',balanceMinor:null}]},'2030-11-05','2030-11-05').count,0);
  const entry=ready.props.snapshot.entries.find(({id}: {id:string})=>id===transfer.entry.id);
  assert.ok(entry);
  await ready.props.onOpen(entry);
  assert.equal(h.input('摘要 / 备注').props.value,'Synthetic chart target');
  assert.equal(f.writes.length,0);
  assert.equal(chart(h.hide()),undefined);
  f.switchOwner();
  h.show();
  await settle();
  assert.equal(chart(h.render())?.props.snapshot.entries.length,0);
 } finally {h.dispose();}
});

test('account-period flow preserves exact amounts and exposes unassigned cash separately',async()=>{
 const f=fixture(),h=harness(f),day='2030-11-05',earlier='2030-11-04';
 const original=await f.seed({kind:'expense',occurredOn:earlier,fromAccountRef:'cash'});
 const income=await f.seed({kind:'income',toAccountRef:'cash',amountMinor:20000});
 const expense=await f.seed({kind:'expense',fromAccountRef:'cash',toAccountRef:'merchant',amountMinor:5000});
 const refund=await f.seed({kind:'refund',originalEntryId:original.entry.id,amountMinor:900});
 const refundOnlyDate='2030-11-06';
 const refundOnly=await f.seed({kind:'refund',occurredOn:refundOnlyDate,originalEntryId:original.entry.id,amountMinor:500});
 const mismatched=await f.seed({kind:'refund',originalEntryId:original.entry.id,toAccountRef:'different',amountMinor:100});
 const unknown=await f.seed({kind:'income',fromAccountRef:'cash',amountMinor:800});
 const outward=await f.seed({kind:'transfer',fromAccountRef:'cash',toAccountRef:'bank',amountMinor:1000});
 const inward=await f.seed({kind:'transfer',fromAccountRef:'bank',toAccountRef:'cash',amountMinor:2000});
 await f.seed({kind:'transfer',fromAccountRef:'bank',toAccountRef:'different',amountMinor:9999});
 await f.seed({kind:'repayment',fromAccountRef:'cash',toAccountRef:'different',amountMinor:1500});
 try{
  const ready=find(await start(h),node=>node.type==='account-flow');
  assert.ok(ready);
  const {snapshot}=ready.props;
  const selected=projectAccountFlow(snapshot,day,day,'cash');
  assert.equal(selected.count,2);
  assert.equal(selected.totalMinor,3000n);
  assert.deepEqual(new Set(selected.edges.flatMap(edge=>edge.entries.map(entry=>entry.id))),new Set([outward.entry.id,inward.entry.id]));
  assert.equal(selected.summary.byKind.income.totalMinor,'20000');
  assert.equal(selected.summary.netExpenseMinor,'4100');
  assert.equal(selected.summary.netRecordedIncomeMinor,'15900');
  assert.deepEqual(selected.incomeEntries.map(entry=>entry.id),[income.entry.id]);
  assert.deepEqual(new Set(selected.netExpenseEntries.map(entry=>entry.id)),new Set([expense.entry.id,refund.entry.id]));
  assert.equal(selected.unassignedCount,2);
  const unassigned=projectAccountFlow(snapshot,day,day,null);
  assert.deepEqual(unassigned.incomeEntries.map(entry=>entry.id),[unknown.entry.id]);
  assert.deepEqual(unassigned.netExpenseEntries.map(entry=>entry.id),[mismatched.entry.id]);
  assert.equal(unassigned.summary.netExpenseMinor,'-100');
  assert.equal(unassigned.count,0);
  assert.equal(projectAccountFlow(snapshot,day,day).summary.netExpenseMinor,'4000');
  assert.equal(projectAccountFlow(snapshot,day,day,'merchant').netExpenseEntries.length,0);
  const refundOnlyFlow=projectAccountFlow(snapshot,refundOnlyDate,refundOnlyDate,'cash');
  assert.deepEqual(refundOnlyFlow.netExpenseEntries.map(entry=>entry.id),[refundOnly.entry.id]);
  assert.equal(refundOnlyFlow.summary.netExpenseMinor,'-500');
  assert.deepEqual(refundOnlyFlow.isolatedAccounts,['cash']);
  assert.deepEqual(projectAccountFlow(snapshot,refundOnlyDate,refundOnlyDate).isolatedAccounts,['cash']);
  assert.deepEqual(f.writes,[]);
 }finally{h.dispose();}
});
