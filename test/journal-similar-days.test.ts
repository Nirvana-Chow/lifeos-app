import assert from 'node:assert/strict';
import test from 'node:test';
import {readJournalHistory,readJournalOriginal} from '../src/personal-journal/history.ts';
import {projectSimilarDays} from '../src/personal-journal/similar-days.ts';
import {activitySourceLocation,readActivitySource} from '../src/personal-daily/activity-review/source-revision.ts';
import type {PublicEntry} from '../src/platform/contracts.ts';
import {journalFixture,journalStatus,journalWithTopic,topicFixture} from './helpers/journal-history.ts';

const base='/api/platform/personal/';
const today='2026-01-01';
const observedAt='2025-12-31T16:00:00.000Z';
const hiking=topicFixture(101,'徒步');
const routeReview=topicFixture(102,'路线复盘');
const memoMarker=topicFixture(103,'思考');
const duplicateName=topicFixture(104,'徒步');
const topics=[hiking,routeReview,memoMarker,duplicateName];

function tagged(row:PublicEntry,...labels:PublicEntry[]):PublicEntry {
 const tagged=journalWithTopic(row,labels[0]);
 if(!('disposition' in tagged.draft)||tagged.draft.personal?.type!=='journal')throw Error('Expected a synthetic journal');
 tagged.draft.personal.links.topics=labels.map(label=>({id:label.id,sourceId:label.source.id,revision:label.revision}));
 return tagged;
}

const anchor=tagged(journalFixture(1,today),hiking,routeReview,memoMarker);
const best=tagged(journalFixture(2,'2025-12-26'),hiking,routeReview);
const sameDay=tagged(journalFixture(3,'2025-12-26'),hiking);
const sameDayMemo=tagged(journalFixture(4,'2025-12-31'),hiking,memoMarker);
const older=tagged(journalFixture(5,'2025-12-29'),routeReview);
const rows=[
 anchor,best,sameDay,sameDayMemo,older,
 tagged(journalFixture(6,'2025-12-30'),memoMarker),
 tagged(journalFixture(7,'2025-12-30'),duplicateName),
 journalFixture(8,'2025-01-01','徒步 #路线复盘 #思考'),
 tagged(journalFixture(9,null),hiking),
 tagged(journalFixture(10,'2026-01-02'),hiking),
 tagged(journalFixture(11,'2025-12-30'),hiking,{...memoMarker,revision:2}),
 tagged(journalFixture(12,'2025-12-30'),{...hiking,source:{...hiking.source,id:routeReview.source.id}}),
 tagged(journalFixture(13,'0000-12-30'),hiking),
];
const status={...journalStatus,allowedTypes:['journal','topic']};
const snapshot=(items:PublicEntry[])=>({scope:'full-current-snapshot',truncated:false,total:items.length,observedAt,items});
type Status=typeof status;
function fixture({
 records=rows, first=status, last=first, journalPatch={}, topicPatch={}, topicStatus=200,
}:{
 records?:PublicEntry[]; first?:Status; last?:Status|number;
 journalPatch?:Record<string,unknown>; topicPatch?:Record<string,unknown>; topicStatus?:number;
}={}){
 const paths:string[]=[];
 let checks=0;
 const fetcher:typeof fetch=async(input,init)=>{
  const path=String(input);
  paths.push(path);
  assert.equal(init?.method??'GET','GET');
  assert.equal(init?.credentials,'same-origin');
  assert.equal(init?.cache,'no-store');
  switch(path){
   case base+'status': {
    const value=checks++%2===0?first:last;
    return typeof value==='number'?Response.json({}, {status:value}):Response.json(value);
   }
   case base+'journal/snapshot': return Response.json({...snapshot(records),...journalPatch});
   case base+'topic/snapshot': return Response.json({...snapshot(topics),...topicPatch},{status:topicStatus});
   case base+'journal/'+best.id: return Response.json({entry:best});
   case base+'journal/'+best.id+'/history':
    return Response.json({scope:'bounded-record-history',truncated:false,items:[best]});
   default: assert.fail('Unexpected synthetic request '+path);
  }
 };
 return {paths,fetcher};
}

test('authorized journal and Memos match the same linked identity, ordered by shared topics then date',async()=>{
 const {paths,fetcher}=fixture();
 const current=await readJournalHistory(fetcher,{includeSimilarDays:true});
 assert.equal(current.history.today,today);
 const result=projectSimilarDays(current.similarDays!,today);
 assert.equal(result.state,'ready');
 if(result.state!=='ready')assert.fail();
 assert.deepEqual(result.days.map(day=>[day.date,day.reasons.map(reason=>reason.title).sort()]),[
  ['2025-12-26',['徒步','路线复盘'].sort()],
  ['2025-12-31',['徒步']],
  ['2025-12-29',['路线复盘']],
 ]);
 assert.deepEqual(result.days[0].reasons.find(reason=>reason.title==='徒步')?.references.map(row=>row.id).sort(),[best.id,sameDay.id]);
 assert.equal(result.days[1].reasons[0].references[0].source,'memos');
 assert.doesNotMatch(JSON.stringify(result),/Synthetic original diary|#路线复盘/);
 assert.deepEqual(paths,['status','journal/snapshot','topic/snapshot','status'].map(path=>base+path));
 const reference=result.days[0].reasons.find(reason=>reason.title==='路线复盘')!.references[0];
 const url=new URL(reference.href,'https://synthetic.invalid');
 assert.equal(url.pathname,'/personal/activity/source');
 assert.deepEqual(activitySourceLocation(Object.fromEntries(url.searchParams)).pin,
  {id:best.id,sourceId:best.source.id,revision:best.revision});
 assert.equal(url.searchParams.get('date'),'2025-12-26');
 assert.equal((await readJournalOriginal(fetcher,reference.id,current.binding,reference)).entry.id,best.id);
 await assert.rejects(readJournalOriginal(fetcher,reference.id,current.binding,{...reference,revision:2}),/版本已变化/);
});

test('scope removed or granted during the read cannot supply topic reasons',async()=>{
 for(const [first,last] of [[status,journalStatus],[journalStatus,status],[journalStatus,journalStatus]]){
  const {fetcher,paths}=fixture({first,last});
  const current=await readJournalHistory(fetcher,{includeSimilarDays:true});
  assert.deepEqual(current.similarDays,{state:'unauthorized'});
  assert.deepEqual(projectSimilarDays(current.similarDays!,today),{state:'unauthorized'});
  assert.equal(paths.includes(base+'topic/snapshot'),first===status);
 }
});

test('opening a similar-day source requires current topic scope across the existing reread',async()=>{
 for(const [first,last] of [[journalStatus,journalStatus],[status,journalStatus]]){
  const {fetcher,paths}=fixture({first,last});
  const reference={id:best.id,sourceId:best.source.id,revision:best.revision};
  await assert.rejects(readJournalOriginal(fetcher,best.id,journalStatus,reference,{requireTopicAccess:true}),/主题读取权限已变化/);
  assert.equal(paths.includes(base+'journal/'+best.id),first===status);
 }
 const permittedJournal=await readJournalOriginal(fixture({last:journalStatus}).fetcher,best.id,journalStatus);
 assert.equal(permittedJournal.entry.id,best.id);
 assert.equal(permittedJournal.topicAccessVerified,false);
});

test('a source URL keeps its recorded revision when the journal is corrected later',async()=>{
 const {similarDays}=await readJournalHistory(fixture().fetcher,{includeSimilarDays:true});
 const result=projectSimilarDays(similarDays!,today);
 if(result.state!=='ready')assert.fail();
 const ref=result.days[0].reasons.find(reason=>reason.title==='路线复盘')!.references[0];
 const url=new URL(ref.href,'https://synthetic.invalid');
 const {pin}=activitySourceLocation(Object.fromEntries(url.searchParams));
 assert.ok(pin);
 const changed={...best,revision:2,draft:{...best.draft,text:'Synthetic corrected body'}};
 const source=await readActivitySource(pin,new AbortController().signal,async input=>{
  if(input===base+'status')return Response.json(status);
  assert.equal(input,base+'journal/'+best.id+'/history');
  return Response.json({scope:'bounded-record-history',truncated:false,items:[changed,best]});
 });
 assert.equal(source.state,'ready');
 if(source.state==='ready'){
  assert.equal(source.revision,1);
  assert.equal(source.currentRevision,2);
  assert.equal(source.text,'Synthetic original diary');
 }
});

test('incomplete or invalid topic snapshots cannot produce a partial match list',async()=>{
 for(const topicPatch of [
  {truncated:true},{total:5},{scope:'bounded-window'},
  {items:[hiking,hiking,routeReview,memoMarker]},
  {items:[{...hiking,source:{...hiking.source,original:{}}},routeReview,memoMarker,duplicateName]},
 ]){
  const current=await readJournalHistory(fixture({topicPatch}).fetcher,{includeSimilarDays:true});
  assert.deepEqual(current.similarDays,{state:'unknown'});
 }
 const rejected=await readJournalHistory(fixture({topicStatus:403}).fetcher,{includeSimilarDays:true});
 assert.deepEqual(rejected.similarDays,{state:'unknown'});
});

test('denied, rebound, truncated or title-only journal snapshots fail before projection',async()=>{
 const titleOnly={...anchor,draft:{...anchor.draft,text:'   '}};
 for(const options of [
  {last:403},{last:{...status,ownerId:'another-synthetic-owner'}},{last:{...status,spaceId:'another-synthetic-space'}},
  {journalPatch:{truncated:true}},{journalPatch:{total:rows.length+1}},{records:[titleOnly]},
 ]){
  await assert.rejects(readJournalHistory(fixture(options).fetcher,{includeSimilarDays:true}));
 }
});

test('known empty, untagged anchor, future anchor and verified no match stay distinct',async()=>{
 async function project(records:PublicEntry[],date=today){
  const {similarDays}=await readJournalHistory(fixture({records}).fetcher,{includeSimilarDays:true});
  return projectSimilarDays(similarDays!,date);
 }
 assert.deepEqual(await project([]),{state:'no-topics',incomplete:false});
 assert.deepEqual(await project([journalFixture(1,today,'徒步 #路线复盘')]),{state:'no-topics',incomplete:false});
 assert.deepEqual(await project([tagged(journalFixture(1,today),memoMarker)]),{state:'no-topics',incomplete:false});
 assert.deepEqual(await project(rows,'2026-01-02'),{state:'future'});
 assert.deepEqual(await project([anchor]),{state:'ready',days:[],incomplete:false});
});

test('unresolved pins leave known matches intact and qualify affected date coverage',async()=>{
 const oldUnchecked=tagged(journalFixture(20,'2025-12-30'),hiking,{...routeReview,revision:2});
 const uncheckedAnchor=tagged(journalFixture(20,today),hiking,{...routeReview,revision:2});
 const undatedUnchecked=tagged(journalFixture(20,null),hiking,{...routeReview,revision:2});
 async function project(records:PublicEntry[],date=today){
  const {similarDays}=await readJournalHistory(fixture({records}).fetcher,{includeSimilarDays:true});
  return projectSimilarDays(similarDays!,date);
 }
 assert.deepEqual(await project([anchor,oldUnchecked]),{state:'ready',days:[],incomplete:true});
 assert.deepEqual(await project([journalFixture(1,today),oldUnchecked]),{state:'no-topics',incomplete:false});
 assert.deepEqual(await project([uncheckedAnchor,best]),{state:'no-topics',incomplete:true});
 assert.deepEqual(await project([anchor,undatedUnchecked]),{state:'ready',days:[],incomplete:false});
 const match=await project([best,sameDayMemo,anchor],'2025-12-31');
 assert.equal(match.state,'ready');
 if(match.state==='ready')assert.deepEqual(match.days.map(day=>day.date),['2025-12-26']);
 const partial=await project([anchor,oldUnchecked,best]);
 assert.equal(partial.state,'ready');
 if(partial.state==='ready'){
  assert.equal(partial.incomplete,true);
  assert.deepEqual(partial.days.map(day=>day.date),['2025-12-26']);
 }
});
