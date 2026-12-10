import test from 'node:test';
import assert from 'node:assert/strict';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import type {CurrentSnapshotSource} from '../src/platform/contracts.ts';
import {readRequirementItem,readRequirementsSnapshot} from '../src/requirements-candidate/client.ts';
import {MemoryPort} from './helpers/platform.ts';
import {requirements} from '../src/platform/requirements.ts';
const config={ownerId:'requirements-owner',ownerEmail:'fixture@example.test',spaceId:'requirements-space',databaseName:'fixture',baseURL:'https://requirements.example.test',approval:'personal-manual-v1',allowedTypes:['todo','journal'],requirementsEnabled:true} as const;
const fields={title:'Synthetic owner input',body:'Private body',phaseId:requirements().roadmap!.phases[0].id,priority:'P3',plannedStartOn:null,plannedEndOn:null};
function setup(enabled=true,storageVerified=true){
 const repo=new MemoryPort(),native=repo.transaction.bind(repo);repo.transaction=(owner,key,fn)=>native(owner,key,tx=>fn({...tx,lockRecordIdentity:async()=>{}}));repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(r=>r.ownerId===owner));
 let owner:string|null=config.ownerId,writable=true,checks=0;
 const handler=createPersonalPlatformHandler({repository:repo,config:{...config,requirementsEnabled:enabled?true:undefined},sessions:{read:async()=>owner?{userId:owner,email:config.ownerEmail}:null},storageVerified,assertWritable:async()=>{checks++;if(!writable)throw Error('closed');}});
 const send=async(path:string,method='GET',body?:unknown,extra:Record<string,string>={})=>{const res=await handler(new Request(config.baseURL+'/api/platform/personal/requirements'+path,{method,headers:{host:'requirements.example.test',origin:config.baseURL,'content-type':'application/json','idempotency-key':'requirements-http-command',...extra},...(body?{body:JSON.stringify(body)}:{})}));return{status:res.status,body:await res.json()};};
 return{repo,send,setOwner:(value:string|null)=>{owner=value;},setWritable:(value:boolean)=>{writable=value;},checks:()=>checks};
}
test('owner requirement create/read/edit/history uses current authorization and same persistent service',async()=>{
 const {send,repo}=setup(),body={spaceId:config.spaceId,confirmed:true,fields};
 assert.equal((await send('/snapshot')).body.total,requirements().requirements.length);
 const created=await send('','POST',body);assert.equal(created.status,201);assert.equal(repo.rows.size,1);
 const id=created.body.entry.id;assert.equal((await send('/'+id)).body.entry.fields.title,fields.title);
 const updated=await send('/'+id,'PATCH',{...body,fields:{...fields,title:'Changed'},expectedRevision:1,baselineBinding:null},{'idempotency-key':'requirements-http-edit'});assert.equal(updated.status,200);assert.equal(updated.body.entry.revision,2);
 const history=await send('/'+id+'/history?limit=1');assert.equal(history.status,200);assert.equal(history.body.items.length,1);assert.equal(history.body.truncated,true);
 assert.equal((await send('/snapshot')).body.total,requirements().requirements.length+1);
});
test('owner HTTP snapshot and detail retain their default shape and negotiate saved timestamps',async()=>{
 const {send,repo,setOwner,setWritable,checks}=setup(),baselineId='LO-REQ-001';
 const include='?include=updatedAt',baseline=await send('/'+baselineId+include);
 assert.equal(baseline.status,200);
 assert.equal(baseline.body.entry.updatedAt,null);
 const created=await send('','POST',{spaceId:config.spaceId,confirmed:true,fields});
 assert.equal(created.status,201);
 const {id,sourceId}=created.body.entry;
 const updatedAt='2026-12-01T09:00:00.000Z';
 repo.rows.get(id)!.updatedAt=updatedAt;
 const writeChecks=checks();setWritable(false);
 const defaultDetail=await send('/'+id),defaultSnapshot=await send('/snapshot');
 assert.equal(defaultDetail.status,200);assert.equal(defaultSnapshot.status,200);
 assert.deepEqual(defaultDetail.body,{entry:created.body.entry});
 assert.equal(defaultSnapshot.body.items.some((item:object)=>Object.hasOwn(item,'updatedAt')),false);
 const detail=await send('/'+id+include),snapshot=await send('/snapshot'+include);
 assert.equal(detail.status,200);assert.equal(snapshot.status,200);
 assert.equal(checks(),writeChecks);
 const selected=readRequirementItem(detail.body.entry),pool=readRequirementsSnapshot(snapshot.body);
 assert.equal(selected.id,id);assert.equal(selected.sourceId,sourceId);
 assert.equal(selected.updatedAt,updatedAt);
 assert.deepEqual(pool.items.find(item=>item.id===id),selected);
 assert.equal(pool.items.find(item=>item.id===baselineId)?.updatedAt,null);
 assert.equal(Object.hasOwn(created.body.entry,'updatedAt'),false);
 setOwner('foreign-owner');
 const denied=await send('/'+id+include);
 assert.equal(denied.status,403);assert.equal(JSON.stringify(denied.body).includes(updatedAt),false);
});
test('timestamp query is limited to snapshot and detail GET without extra parameters',async()=>{
 const {send,repo,checks}=setup(),id='/LO-REQ-001',include='?include=updatedAt';
 for(const [path,method] of [['/snapshot?include=invalid','GET'],[id+include+'&include=updatedAt','GET'],[id+include+'&limit=1','GET'],['/development-progress'+include,'GET'],[id+'/history'+include,'GET'],[id+include,'PATCH'],[include,'POST']]){
  const response=await send(path,method);
  assert.equal(response.status,400,method+' '+path);
  assert.equal(response.body.error.code,'INVALID_QUERY');
 }
 assert.equal(checks(),0);assert.equal(repo.rows.size,0);
});
test('owner requirements deny foreign session, bearer, cross-origin, closed writes and oversized body; module closed by default',async()=>{
 const f=setup(),body={spaceId:config.spaceId,confirmed:true,fields};
 f.setOwner('foreign-owner');assert.equal((await f.send('/snapshot')).status,403);
 f.setOwner(null);assert.equal((await f.send('/snapshot')).status,401);
 f.setOwner(config.ownerId);assert.equal((await f.send('','POST',body,{authorization:'Bearer synthetic'})).status,403);
 assert.equal((await f.send('','POST',body,{origin:'https://foreign.example.test'})).status,403);
 assert.equal((await f.send('','POST',{...body,fields:{...fields,body:'x'.repeat(131073)}})).status,413);
 f.setWritable(false);assert.equal((await f.send('','POST',body)).status,503);assert.equal((await f.send('/snapshot')).status,200);
 assert.equal((await setup(false).send('/snapshot')).status,404);assert.equal(f.repo.rows.size,0);
});

test('development progress refuses unverified storage and scopes its read to current requirement sources',async()=>{
 const {send,repo}=setup(true,false);
 const readSnapshot=repo.readCurrentSnapshot!;
 let reads=0;
 repo.readCurrentSnapshot=async owner=>{reads++;return readSnapshot(owner);};
 Object.assign(repo,{readCurrentSnapshotBySource:repo.readCurrentSnapshot});
 const result=await send('/development-progress');
 assert.equal(result.status,503);
 assert.equal(result.body.error.code,'PERSONAL_STORAGE_UNAVAILABLE');
 assert.equal(reads,0);
 assert.equal((await send('/snapshot')).status,200);
 assert.equal(reads,1);
 const qualified=setup();
 const scopes:unknown[]=[];
 qualified.repo.readCurrentSnapshot=async owner=>{
  assert.equal(owner,config.ownerId);
  scopes.push(undefined);
  return [];
 };
 Object.assign(qualified.repo,{readCurrentSnapshotBySource:async(owner:string,source:CurrentSnapshotSource)=>{
  assert.equal(owner,config.ownerId);
  scopes.push(source);
  return [];
 }});
 const verified=await qualified.send('/development-progress');
 assert.equal(verified.status,200);
 assert.equal(typeof verified.body.counts,'object');
 assert.equal((await qualified.send('/snapshot')).status,200);
 assert.deepEqual(scopes,[{spaceId:config.spaceId,marker:'personal-requirement-v2'},undefined]);
});
