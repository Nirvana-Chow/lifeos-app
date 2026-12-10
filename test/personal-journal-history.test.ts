import test from 'node:test';
import assert from 'node:assert/strict';
import {beijingJournalDate,projectJournalHistory,projectJournalListSnapshot,journalRecordHref,readJournalHistory,readJournalList,readJournalOriginal,rereadJournalTags} from '../src/personal-journal/history.ts';
import {journalRoutineTemplate} from '../src/personal-journal/routine.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {journalFixture,journalStatus,journalWithTopic,topicFixture} from './helpers/journal-history.ts';
import {MemoryPort} from './helpers/platform.ts';

test('history today uses the server instant in Beijing across midnight, independent of client timezone',()=>{
 assert.equal(beijingJournalDate('2026-11-12T15:59:59.000Z'),'2026-11-12');
 assert.equal(beijingJournalDate('2026-11-12T16:00:00.000Z'),'2026-11-13');
 assert.throws(()=>beijingJournalDate('2026-11-13'));
 assert.throws(()=>beijingJournalDate('2026-02-30T00:00:00.000Z'));
});
test('same-day history uses recorded dates, strictly past years and stable IDs',()=>{
 const entries=[journalFixture(5,'2026-11-13'),journalFixture(4,'2027-11-13'),journalFixture(3,'2025-11-13'),journalFixture(1,'2024-11-13'),journalFixture(2,'2025-11-13'),journalFixture(6,'2025-11-12'),journalFixture(7,null)];
 const result=projectJournalHistory(entries,'2026-11-12T16:00:00.000Z');
 assert.equal(result.today,'2026-11-13');
 assert.deepEqual(result.matches.map(row=>row.id),[entries[2].id,entries[4].id,entries[3].id]);
 assert.deepEqual(result.coverage,{count:7,dated:6,undated:1,from:'2024-11-13',to:'2027-11-13',historicalCompleteness:'unknown'});
 assert.equal(result.matches[0].href,'/personal/journal?record='+entries[2].id);
 assert.throws(()=>journalRecordHref('../private'));
});
test('one verified history projection carries every saved date and its stable source revision',()=>{
 const original=journalFixture(1,'2026-11-13'),entry={...original,revision:3,draft:{...original.draft,text:'Revised synthetic text'}},undated=journalFixture(2,null);
 const result=projectJournalHistory([entry,undated],'2026-11-13T00:00:00.000Z');
 assert.equal(result.rows.length,2);
 assert.deepEqual(result.rows.find(row=>row.id===entry.id),{id:entry.id,sourceId:entry.source.id,revision:3,title:'Synthetic diary 1',text:'Revised synthetic text',occurredOn:'2026-11-13',href:journalRecordHref(entry.id)});
 assert.equal(result.rows.find(row=>row.id===undated.id)?.occurredOn,null);
});
test('leap-day records are only shown on February 29 and empty coverage remains unknown',()=>{
 assert.equal(projectJournalHistory([journalFixture(1,'2020-02-29')],'2024-02-29T04:00:00.000Z').matches.length,1);
 assert.equal(projectJournalHistory([journalFixture(1,'2020-02-29')],'2025-02-28T04:00:00.000Z').matches.length,0);
 assert.deepEqual(projectJournalHistory([],'2026-11-13T04:00:00.000Z').coverage,{count:0,dated:0,undated:0,from:null,to:null,historicalCompleteness:'unknown'});
});
function fetcher(routes:Record<string,unknown>){return async(input:RequestInfo|URL)=>Response.json(routes[String(input)]);}
const root='/api/platform/personal/';
test('history accepts only the complete validated owner snapshot, never partial counts or foreign records',async()=>{
 const entry=journalFixture(1,'2025-11-13');
 const routes={[root+'status']:journalStatus,[root+'journal/snapshot']:{scope:'full-current-snapshot',items:[entry],total:1,truncated:false,observedAt:'2026-11-13T00:00:00.000Z'}};
 assert.equal((await readJournalHistory(fetcher(routes))).history.matches[0].id,entry.id);
 for(const patch of [{truncated:true},{total:2},{scope:'bounded-window'},{observedAt:'invalid'},{items:[{...entry,source:{...entry.source,original:{}}}]}])await assert.rejects(readJournalHistory(fetcher({...routes,[root+'journal/snapshot']:{...routes[root+'journal/snapshot'],...patch}})));
});
test('history rejects identity changes across reads and closed or unauthenticated access',async()=>{
 let reads=0;
 await assert.rejects(readJournalHistory(async input=>String(input).endsWith('/status')?Response.json({...journalStatus,spaceId:++reads===1?journalStatus.spaceId:'changed'}):Response.json({scope:'full-current-snapshot',items:[],total:0,truncated:false,observedAt:'2026-11-13T00:00:00.000Z'})));
 await assert.rejects(readJournalHistory(async()=>Response.json({error:{message:'Sign in'}},{status:401})));
 await assert.rejects(readJournalHistory(fetcher({[root+'status']:{...journalStatus,allowedTypes:[]}})));
});
test('original link reads the selected stable record and preserves immutable original independently of edits',async()=>{
 const original=journalFixture(1,'2025-11-13'),entry={...original,revision:2,draft:{...original.draft,text:'Synthetic corrected diary'}};
 const routes={[root+'status']:journalStatus,[root+'journal/'+entry.id]:{entry},[root+'journal/'+entry.id+'/history']:{items:[entry,original],scope:'bounded-record-history',truncated:false}};
 const result=await readJournalOriginal(fetcher(routes),entry.id,journalStatus);
 assert.equal(result.entry.id,entry.id);assert.equal(result.original.text,'Synthetic original diary');assert.equal(result.current.text,'Synthetic corrected diary');
 await assert.rejects(readJournalOriginal(fetcher({...routes,[root+'journal/'+entry.id]:{entry:journalFixture(2,'2025-11-13')}}),entry.id,journalStatus));
 await assert.rejects(readJournalOriginal(fetcher({...routes,[root+'status']:{...journalStatus,ownerId:'another'}}),entry.id,journalStatus));
});
test('an original GET must reject a reference superseded since the full snapshot',async()=>{
 const entry=journalFixture(1,'2026-11-13');
 const routes={[root+'status']:journalStatus,[root+'journal/'+entry.id]:{entry},[root+'journal/'+entry.id+'/history']:{items:[entry],scope:'bounded-record-history',truncated:false}};
 const reference={id:entry.id,sourceId:entry.source.id,revision:entry.revision};
 assert.equal((await readJournalOriginal(fetcher(routes),entry.id,journalStatus,reference)).entry.id,entry.id);
 for(const changed of [{...reference,revision:2},{...reference,sourceId:journalFixture(2,null).source.id},{...reference,id:journalFixture(2,null).id}]){
  await assert.rejects(readJournalOriginal(fetcher(routes),entry.id,journalStatus,changed),/版本已变化/);
 }
});

test('only an exact, current owner topic pin classifies a record as a memo',async()=>{
 const memoTopic=topicFixture(101,'随手记'),thinking=topicFixture(102,'思考'),ordinary=topicFixture(103,'阅读思考整理');
 const memo=journalWithTopic(journalFixture(1,'2025-11-13','Existing memo source text'),memoTopic);
 const thought=journalWithTopic(journalFixture(2,'2026-11-13'),thinking);
 const diary=journalWithTopic(journalFixture(3,'2026-11-13','正文提到随手记和思考'),ordinary);
 const stale=journalWithTopic(journalFixture(4,'2026-11-13'),{...memoTopic,revision:2});
 const items=[memo,thought,diary,stale],topics=[memoTopic,thinking,ordinary];
 const snapshot=(items:unknown[])=>({scope:'full-current-snapshot',items,total:items.length,truncated:false,observedAt:'2026-11-12T16:00:00.000Z'});
 const routes={[root+'status']:{...journalStatus,allowedTypes:['journal','topic']},[root+'journal/snapshot']:snapshot(items),[root+'topic/snapshot']:snapshot(topics)};
 const result=await readJournalHistory(fetcher(routes));
 assert.deepEqual(result.sources.memos.rows.map(row=>row.id).sort(),[memo.id,thought.id]);
 assert.deepEqual(result.sources.diary.rows.map(row=>row.id),[diary.id]);
 assert.deepEqual(result.sources.unclassified.map(row=>row.id),[stale.id]);
 assert.equal(result.sources.memos.matches[0].text,'Existing memo source text');
 assert.equal(result.history.rows.length,4);
 const unchecked=await readJournalHistory(fetcher({...routes,[root+'topic/snapshot']:{...snapshot(topics),truncated:true}}));
 assert.equal(unchecked.sources.memos.rows.length,0);
 assert.equal(unchecked.sources.diary.rows.length,0);
 assert.equal(unchecked.sources.unclassified.length,4);
});

test('tag browsing groups current saved references across journal and memos, without guessing names',async()=>{
 const memoMarker=topicFixture(101,'思考'),shared=topicFixture(102,'读书'),other=topicFixture(103,'读书');
 const memo=journalWithTopic(journalFixture(1,'2025-11-13'),memoMarker,shared);
 const diary=journalWithTopic(journalFixture(2,'2026-11-13'),shared);
 const separate=journalWithTopic(journalFixture(3,null),other);
 const stale=journalWithTopic(journalFixture(4,'2026-11-13'),{...shared,revision:2});
 const items=[memo,diary,separate,stale],topics=[memoMarker,shared,other];
 const snapshot=(rows:unknown[])=>({scope:'full-current-snapshot',items:rows,total:rows.length,truncated:false,observedAt:'2026-11-12T16:00:00.000Z'});
 const routes={[root+'status']:{...journalStatus,allowedTypes:['journal','topic']},[root+'journal/snapshot']:snapshot(items),[root+'topic/snapshot']:snapshot(topics)};
 const found=await readJournalHistory(fetcher(routes));
 const tags=new Map(found.tagGroups?.map(({id,title,rows})=>[id,{title,records:rows.map(row=>row.id).sort()}]));
 assert.deepEqual(tags.get(shared.id),{title:'读书',records:[memo.id,diary.id].sort()});
 assert.deepEqual(tags.get(other.id),{title:'读书',records:[separate.id]});
 assert.ok(![...tags.values()].some(tag=>tag.records.includes(stale.id)));
 let statusReads=0;
 const denied=await readJournalHistory(async input=>String(input)===root+'status'&&++statusReads===2
  ?Response.json(journalStatus):fetcher(routes)(input));
 assert.equal(denied.tagGroups,null);
 const unchecked=await readJournalHistory(fetcher({...routes,[root+'topic/snapshot']:{...snapshot(topics),truncated:true}}));
 assert.equal(unchecked.tagGroups,null);
 const changed={...shared,revision:2};
 const refreshed=await rereadJournalTags(fetcher({...routes,[root+'topic/snapshot']:snapshot([memoMarker,changed,other])}),found.binding,found.tagGroups!);
 assert.deepEqual(refreshed?.map(tag=>tag.id).sort(),[memoMarker.id,other.id]);
 const originalReads:string[]=[];
 const oldTag=found.tagGroups!.find(tag=>tag.id===shared.id)!;
 const originalRoute=fetcher({...routes,[root+'topic/'+shared.id]:{entry:changed}});
 await assert.rejects(readJournalOriginal(async path=>{
  originalReads.push(String(path));
  return originalRoute(path);
 },diary.id,found.binding,undefined,{topic:oldTag}),/标签已变化/);
 assert.deepEqual(originalReads,[root+'status',root+'topic/'+shared.id]);
});

test('the Records list keeps the displayed excerpts, routine section and verified topic pins',async()=>{
 const observedAt='2026-11-12T16:00:00.000Z';
 const topic=topicFixture(9,'思考');
 const todayRoutine=journalRoutineTemplate.replace('## 发生\n','## 发生\n合成发生事项\n第二行\n');
 const old=journalFixture(1,'2025-11-13',todayRoutine);
 const today=journalFixture(2,'2026-11-13',todayRoutine);
 const memo=journalWithTopic(journalFixture(3,null,'  '+('🙂'.repeat(158))+'\n\t字  尾部哨兵'),topic);
 const snapshot=projectJournalListSnapshot([old,today,memo],journalStatus,observedAt);
 const path=root+'journal/snapshot?view=records';
 const status={...journalStatus,allowedTypes:['journal','topic'],writable:true};
 const routes={
  [root+'status']:status,[path]:snapshot,
  [root+'topic/snapshot']:{scope:'full-current-snapshot',items:[topic],total:1,truncated:false},
 };
 const result=await readJournalList(fetcher(routes));
 assert.deepEqual(result.sources.diary.rows.map(({id,happened})=>[id,happened]),[[today.id,'合成发生事项\n第二行'],[old.id,null]]);
 assert.equal(result.sources.diary.matches[0].href,journalRecordHref(old.id));
 const row=result.sources.memos.rows[0];
 assert.equal(row.memoExcerpt,'🙂'.repeat(158)+' 字…');
 assert.equal(row.calendarExcerpt,' '+'🙂'.repeat(79)+'\ud83d');
 assert.equal(row.occurredOn,null);
 assert.equal(result.tagGroups?.[0].rows[0].id,memo.id);
 assert.ok(!JSON.stringify(snapshot).includes('尾部哨兵'));
 const fetchRoutes=fetcher(routes);
 let statuses=0;
 const revoked=await readJournalList(async input=>input===root+'status'&&++statuses===2
  ?Response.json(journalStatus):fetchRoutes(input));
 assert.equal(revoked.sources.memos.rows.length,0);
 assert.equal(revoked.sources.unclassified[0].id,memo.id);
 assert.equal(revoked.tagGroups,null);
 assert.equal(revoked.canComposeMemo,false);
 for(const invalid of [
  {...snapshot,ownerId:'different-owner'},{...snapshot,spaceId:'different-space'},{...snapshot,truncated:true},
  {...snapshot,items:[snapshot.items[0],...snapshot.items.slice(0,-1)]},
  {...snapshot,items:snapshot.items.map(item=>({...item,happened:'unexpected occurrence'}))},
 ])await assert.rejects(readJournalList(fetcher({...routes,[path]:invalid})));
});

test('owner HTTP serves only the Records projection and keeps full snapshots, detail and history intact',async t=>{
 const repository=new MemoryPort();
 const baseURL='https://synthetic-records-list.example.invalid';
 const owner={userId:journalStatus.ownerId,email:'records@example.invalid'};
 const config={ownerId:owner.userId,spaceId:journalStatus.spaceId,ownerEmail:owner.email,baseURL,
  databaseName:'fixture',approval:'personal-manual-v1',allowedTypes:['journal']} as const;
 const original=journalFixture(1,'2025-11-13','immutable-synthetic-sentinel '.repeat(500));
 const current={...original,revision:2,draft:{...original.draft,text:'current synthetic text '.repeat(500)+'current-tail-sentinel'}};
 const stored={...current,ownerId:owner.userId};
 repository.rows.set(current.id,stored);
 repository.historyRows.push({...original,ownerId:owner.userId},stored);
 let actor:typeof owner|null=owner,expireAfterRead=false;
 repository.readCurrentSnapshot=async ownerId=>{
  if(expireAfterRead)actor=null;
  return structuredClone([...repository.rows.values()].filter(row=>row.ownerId===ownerId));
 };
 const handler=createPersonalPlatformHandler({repository,config,storageVerified:true,
  sessions:{read:async()=>actor},assertWritable:async()=>{throw Error('Synthetic read-only environment');}});
 const get=(path:string)=>handler(new Request(baseURL+root+path,{headers:{host:new URL(baseURL).host}}));
 const full=await get('journal/snapshot'),list=await get('journal/snapshot?view=records');
 assert.equal(full.status,200);
 assert.equal(list.status,200);
 assert.equal(list.headers.get('cache-control'),'private, no-store');
 assert.equal(list.headers.get('vary'),'Cookie');
 const fullText=await full.text(),listText=await list.text();
 assert.deepEqual(JSON.parse(fullText).items,[current]);
 assert.ok(Buffer.byteLength(listText)<Buffer.byteLength(fullText)/10);
 assert.ok(!/immutable-synthetic-sentinel|current-tail-sentinel|"draft"|"original"/.test(listText));
 assert.deepEqual((await (await get('journal/'+current.id)).json()).entry,current);
 assert.deepEqual((await (await get('journal/'+current.id+'/history')).json()).items,[current,original]);
 assert.deepEqual(repository.rows.get(current.id),stored);
 assert.equal((await get('journal/snapshot?view=records&view=records')).status,400);
 assert.equal((await get('topic/snapshot?view=records')).status,400);
 actor={...owner,userId:'foreign-owner'};
 assert.equal((await get('journal/snapshot?view=records')).status,403);
 actor=owner;expireAfterRead=true;
 const denied=await get('journal/snapshot?view=records');
 assert.equal(denied.status,401);
 assert.doesNotMatch(await denied.text(),/Synthetic diary 1|immutable-synthetic-sentinel|current-tail-sentinel/);
 t.diagnostic(JSON.stringify({fullBytes:Buffer.byteLength(fullText),listBytes:Buffer.byteLength(listText),storage:'synthetic memory'}));
});
