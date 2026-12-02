import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryPort} from './helpers/platform.ts';
import {PersonalService} from '../src/personal-candidate/service.ts';
import type {PersonalConfig} from '../src/personal-candidate/config.ts';
const mod=await import('../src/personal-search/client.ts').catch(()=>null);
const model=await import('../src/personal-search/model.ts').catch(()=>null);
const config:PersonalConfig={ownerId:'search-synthetic-owner',ownerEmail:'search@example.invalid',spaceId:'search-synthetic-space',databaseName:'lifeos_platform_test_local',allowedTypes:['todo','journal'],approval:'personal-manual-v1',baseURL:'https://search.example.invalid'};
async function fixture(){const repo=new MemoryPort();repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));const service=new PersonalService(repo,config),entry=(await service.mutate(config.ownerId,'todo',null,{spaceId:config.spaceId,confirmed:true,fields:{title:'A task',notes:'prefix '.repeat(30)+'needle at the end',dueOn:null,status:'open'}},'client-search-fixture')).entry;const paths:string[]=[];let statusReads=0;const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{assert.equal(init?.cache,'no-store');assert.equal(init?.credentials,'same-origin');assert.ok(!init?.method||init.method==='GET');const url=new URL(String(input),config.baseURL);assert.equal(url.origin,config.baseURL);paths.push(url.pathname);if(url.pathname==='/api/platform/personal/status'){statusReads++;return Response.json({scope:'personal-manual-candidate',ownerId:config.ownerId,spaceId:config.spaceId,storageVerified:true});}if(url.pathname.endsWith('/search'))return Response.json(await service.search(config.ownerId,url.searchParams.get('q')!));return Response.json({entry:await service.get(config.ownerId,'todo',entry.id)});};return{entry,paths,fetcher,statusReads:()=>statusReads};}
test('owner search projects meaningful excerpts, unknown dates and stable record URLs while independently reading original',async()=>{assert.ok(mod);assert.ok(model);const f=await fixture();const result=await mod.loadPersonalSearch('needle',{type:'todo',id:f.entry.id},undefined,f.fetcher);assert.equal(result.rows.length,1);const row=result.rows[0];assert.equal(row.date,null);assert.equal(row.type,'todo');assert.equal(row.id,f.entry.id);assert.equal(row.sourceId,f.entry.source.id);assert.match(row.excerpt,/needle at the end/);assert.equal(result.detail?.text,'notes'in f.entry.draft?f.entry.draft.notes:'');assert.equal(f.statusReads(),2);assert.ok(f.paths.includes('/api/platform/personal/todo/'+f.entry.id));const href=model.searchHref('a & b',{type:'todo',id:f.entry.id});assert.equal(href,'/personal/search?q=a+%26+b&type=todo&id='+f.entry.id);assert.equal(model.searchHref('a & b'),'/personal/search?q=a+%26+b');});
test('partial snapshots and missing title fail truthfully instead of returning empty results',async()=>{assert.ok(mod);const f=await fixture();for(const mutate of [(v:any)=>({...v,scope:'bounded-window'}),(v:any)=>({...v,coverage:{...v.coverage,matched:99}}),(v:any)=>({...v,items:[{...v.items[0],draft:{...v.items[0].draft,title:undefined}}]})])await assert.rejects(mod.loadPersonalSearch('',null,undefined,async(input,init)=>{const response=await f.fetcher(input,init);return String(input).includes('/search?')?Response.json(mutate(await response.json())):response;}),/完整|核对/);});
test('auth loss during the original read or final identity check never returns earlier search results',async()=>{assert.ok(mod);const f=await fixture();await assert.rejects(mod.loadPersonalSearch('needle',{type:'todo',id:f.entry.id},undefined,async(input,init)=>String(input).includes('/todo/')?Response.json({error:{code:'AUTH_REQUIRED'}},{status:401}):f.fetcher(input,init)),{kind:'auth'});let statuses=0;await assert.rejects(mod.loadPersonalSearch('needle',null,undefined,async(input,init)=>{if(String(input).endsWith('/status')&&++statuses===2)return Response.json({scope:'personal-manual-candidate',ownerId:'different-owner',spaceId:config.spaceId,storageVerified:true});return f.fetcher(input,init);}),{kind:'auth'});});
test('empty coverage differs from no match; stale detail is unavailable, and body absence is not metadata',async()=>{assert.ok(mod);assert.ok(model);const f=await fixture();for(const scanned of [0,3]){const value=await mod.loadPersonalSearch('none',null,undefined,async(input,init)=>String(input).includes('/search?')?Response.json({scope:'full-current-snapshot',query:'none',items:[],coverage:{types:['todo'],scanned,matched:0}}):f.fetcher(input,init));assert.equal(value.coverage.scanned,scanned);assert.equal(value.rows.length,0);}const value=await mod.loadPersonalSearch('needle',{type:'todo',id:f.entry.id},undefined,async(input,init)=>String(input).includes('/todo/')?Response.json({error:{code:'NOT_FOUND'}},{status:404}):f.fetcher(input,init));assert.equal(value.detail,null);assert.equal(value.detailUnavailable,true);const empty=model.searchRow({...f.entry,draft:{title:'Only title',notes:'',dueOn:'2026-11-13',status:'open'}},config.spaceId,'only');assert.equal(empty.excerpt,'');assert.equal(empty.date,'2026-11-13');});

test('date-filtered client preserves URL context and rejects a mismatched or out-of-range response', async () => {
 assert.ok(mod);
 assert.ok(model);
 const f = await fixture();
 const range = {from: '2025-12-31', to: '2026-01-01'};
 const selection = {type: 'todo', id: f.entry.id} as const;
 const fetcher = async (input: RequestInfo|URL, init?: RequestInit) => {
  const response = await f.fetcher(input,init);
  if (!String(input).includes('/search?')) return response;
  const params = new URL(String(input),config.baseURL).searchParams;
  assert.equal(params.get('from'),range.from);
  assert.equal(params.get('to'),range.to);
  const value = await response.json();
  value.items[0].draft.dueOn = range.from;
  return Response.json({...value,...range});
 };
 const data = await mod.loadPersonalSearch('needle',selection,undefined,fetcher,range);
 assert.equal(data.rows[0].date,range.from);
 assert.equal(data.detail?.id,selection.id);
 assert.equal(model.searchHref('needle',selection,range),'/personal/search?q=needle&from=2025-12-31&to=2026-01-01&type=todo&id='+selection.id);
 assert.equal(model.searchHref('needle',undefined,range),'/personal/search?q=needle&from=2025-12-31&to=2026-01-01');
 for (const fault of ['range','date']) {
  await assert.rejects(mod.loadPersonalSearch('needle',null,undefined,async (input,init) => {
   const response = await fetcher(input,init);
   if (!String(input).includes('/search?')) return response;
   const value = await response.json();
   if (fault === 'range') value.to = '2026-01-02';
   else value.items[0].draft.dueOn = null;
   return Response.json(value);
  },range),{kind:'unavailable'});
 }
});

test('one dialog result rereads only its bound original, and a changed owner or source releases no details',async()=>{
 assert.ok(mod);
 const f=await fixture(),signal=new AbortController().signal;
 const results=await mod.loadPersonalSearch('needle',null,signal,f.fetcher);
 const row=results.rows[0];
 const visits=f.paths.length;
 const detail=await mod.loadPersonalSearchOriginal(results,row,signal,f.fetcher);
 assert.equal(detail.detail?.sourceId,row.sourceId);
 assert.deepEqual(f.paths.slice(visits),['/api/platform/personal/status','/api/platform/personal/todo/'+row.id,'/api/platform/personal/status']);
 await assert.rejects(mod.loadPersonalSearchOriginal(results,{...row,sourceId:'11111111-1111-4111-8111-111111111111'},signal,f.fetcher),{kind:'unavailable'});
 for(const changedAt of [1,2]){
  const paths:string[]=[];
  let checks=0;
  const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
   const path=String(input);paths.push(path);
   if(path.endsWith('/status')&&++checks===changedAt)return Response.json({scope:'personal-manual-candidate',storageVerified:true,ownerId:'changed-owner',spaceId:config.spaceId});
   return f.fetcher(input,init);
  };
  await assert.rejects(mod.loadPersonalSearchOriginal(results,row,signal,fetcher),{kind:'auth'});
  assert.equal(paths.includes('/api/platform/personal/todo/'+row.id),changedAt===2);
 }
});

test('month-day page rejects wrong date or page metadata and hides previously read rows after lost access',async()=>{
 assert.ok(mod);
 const f=await fixture();
 let identityChecks=0;
 const fetchPage=(fault:'date'|'page'|'length'|'revoked'|null):typeof fetch=>async(input,init)=>{
  const value=await f.fetcher(input,init);
  const url=new URL(String(input),config.baseURL);
  if(url.pathname.endsWith('/status')&&++identityChecks===2&&fault==='revoked')
   return Response.json({error:{code:'AUTH_REQUIRED'}},{status:403});
  if(!url.pathname.endsWith('/search'))return value;
  assert.equal(url.searchParams.get('monthDay'),'02-29');
  assert.equal(url.searchParams.get('searchPage'),'2');
  const entry={...f.entry,draft:{...f.entry.draft,dueOn:fault==='date'?'2024-02-28':'2024-02-29'}};
  return Response.json({scope:'filtered-current-page',query:'needle',monthDay:'02-29',page:fault==='page'?1:2,
   items:fault==='length'?[]:[entry],coverage:{types:['todo'],scanned:51,matched:51}});
 };
 const dates={monthDay:'02-29'};
 const result=await mod.loadPersonalSearch('needle',null,undefined,fetchPage(null),dates,2);
 assert.equal(result.page,2);
 assert.equal(result.rows[0].id,f.entry.id);
 for(const fault of ['date','page','length','revoked'] as const){
  identityChecks=0;
  await assert.rejects(mod.loadPersonalSearch('needle',null,undefined,fetchPage(fault),dates,2),{kind:fault==='revoked'?'auth':'unavailable'});
 }
});

test('a continuation bound to another owner or space stops before reading search results',async()=>{
 assert.ok(mod);
 const f=await fixture(),signal=new AbortController().signal;
 for(const binding of [{ownerId:'other-owner',spaceId:config.spaceId},{ownerId:config.ownerId,spaceId:'other-space'}]){
  const start=f.paths.length;
  await assert.rejects(mod.loadPersonalSearch('needle',null,signal,f.fetcher,{},1,binding),{kind:'auth'});
  assert.deepEqual(f.paths.slice(start),['/api/platform/personal/status']);
 }
});
