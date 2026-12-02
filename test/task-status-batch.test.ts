import assert from 'node:assert/strict';
import test from 'node:test';
import {makePersonalCommand, type PersonalCommand} from '../src/personal-candidate/client.ts';
import {TaskStatusBatch,type BatchStatusTarget} from '../src/personal-candidate/task-status-batch.ts';
import type {TodoDraft} from '../src/platform/domain.ts';

const scope={ownerId:'synthetic-owner',spaceId:'synthetic-space'};
const target=(index:number):BatchStatusTarget=>({id:`10000000-0000-4000-8000-00000000000${index}`,
 sourceId:`20000000-0000-4000-8000-00000000000${index}`,revision:4,title:`Synthetic ${index}`});
const command=(row:BatchStatusTarget,status:TodoDraft['status']='in_progress')=>makePersonalCommand(scope,'todo',row.id,
 {title:row.title,notes:'original notes',dueOn:null,status},'todo-status-batch-'+row.id,true,row.revision);
function fixture(){
 const values=new Map<string,string>();
 const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>void values.set(key,value),removeItem:(key:string)=>void values.delete(key)};
 return {values,storage,open:()=>new TaskStatusBatch(scope,storage)};
}

test('partial success stops before the next row, and reload retries only the original exact command',async()=>{
 const state=fixture(),first=state.open(),rows=[target(1),target(2),target(3)];
 first.start(rows);
 const sent:{command:PersonalCommand;recovery:boolean}[]=[];
 await first.run(command,async(row,request,recovery)=>{
  sent.push({command:request,recovery});
  return row.id===rows[0].id?'verified':'unknown';
 });
 assert.deepEqual(first.rows.map(row=>row.state),['verified','unknown','queued']);
 const resumed=state.open();
 await resumed.run(()=>assert.fail('a queued row must wait for another confirmation'),async(_row,request,recovery)=>{
  sent.push({command:request,recovery});return 'verified';
 });
 assert.deepEqual(resumed.rows.map(row=>row.state),['verified','verified','queued']);
 await resumed.run(command,async(_row,request,recovery)=>{
  sent.push({command:request,recovery});return 'verified';
 });
 assert.deepEqual(sent,[{command:command(rows[0]),recovery:false},{command:command(rows[1]),recovery:false},
  {command:command(rows[1]),recovery:true},{command:command(rows[2]),recovery:false}]);
 assert.deepEqual(resumed.rows.map(row=>row.state),['verified','verified','verified']);
});

test('chosen status freezes with the rows while a legacy array still recovers in progress',async()=>{
 const row=target(1),later=target(2);
 for(const status of ['open','done','cancelled'] as const){
  const state=fixture(),first=state.open();
  first.start([row,later],status);
  const queued=state.open();
  assert.equal(queued.targetStatus,status);
  await queued.run(command,async(_row,request,recovery,targetStatus)=>{
   assert.equal(recovery,false);assert.equal(targetStatus,status);assert.deepEqual(request,command(row,status));
   return 'unknown';
  });
  const storedEntry=[...state.values][0];
  assert.ok(storedEntry);
  const [storageKey,persisted]=storedEntry;
  state.values.set(storageKey,JSON.stringify({...JSON.parse(persisted),targetStatus:'in_progress'}));
  assert.throws(state.open,/保留的待办请求无法核对/);
  state.values.set(storageKey,persisted);
  const resumed=state.open();
  await resumed.run(()=>assert.fail('the pending command should already be retained'),async(_row,request,recovery,targetStatus)=>{
   assert.equal(recovery,true);assert.equal(targetStatus,status);assert.deepEqual(request,command(row,status));
   return 'verified';
  });
  await resumed.run(command,async(_row,request,recovery,targetStatus)=>{
   assert.equal(recovery,false);assert.equal(targetStatus,status);assert.deepEqual(request,command(later,status));
   return 'verified';
  });
  assert.deepEqual(resumed.rows.map(row=>row.state),['verified','verified']);
 }
 const legacy=fixture();
 const key='lifeos.personal.todo-status-batch.v1:'+scope.ownerId+':'+scope.spaceId;
 const rows=[{...row,state:'unknown',command:command(row)},{...later,state:'queued',command:null}];
 legacy.values.set(key,JSON.stringify(rows));
 const restored=legacy.open();
 assert.equal(restored.targetStatus,'in_progress');
 await restored.run(()=>assert.fail('the legacy request must be eligible for exact replay'),async(_row,request,recovery,status)=>{
  assert.equal(status,'in_progress');assert.equal(recovery,true);assert.deepEqual(request,command(row));
  return 'verified';
 });
 const retained=JSON.parse(legacy.values.get(key)!);
 assert.ok(Array.isArray(retained),'in-progress batches remain readable by the previous client');
 assert.deepEqual(retained[0].command,rows[0].command);
 assert.equal(retained[1].state,'queued');
});

test('changed revision and failed retention stop before mutation and never silently rebase',async()=>{
 const state=fixture(),batch=state.open();
 assert.throws(()=>batch.start([target(1),target(1)]));
 batch.start([target(1),target(2)]);
 await batch.run(()=>null,async()=>assert.fail('stale row was sent'));
 assert.deepEqual(batch.rows.map(row=>row.state),['conflict','queued']);
 assert.throws(()=>batch.start([target(1)]));
 batch.clear();
 batch.start([target(1)]);
 state.storage.setItem=()=>{throw Error('denied');};
 await assert.rejects(batch.run(command,async()=>assert.fail('unretained command was sent')),/denied/);
 assert.equal(batch.rows[0].state,'queued');
});

test('a stale holder cannot overwrite a result verified after remount or clear a newer batch',async()=>{
 const state=fixture(),first=state.open(),beforeStart=state.open(),row=target(1);
 first.start([row]);
 const pending=Promise.withResolvers<'unknown'>();
 const oldRun=first.run(command,()=>pending.promise);
 assert.equal(first.rows[0].state,'unknown');
 assert.throws(()=>beforeStart.clear(),/批次已变化/);

 const remounted=state.open();
 await remounted.run(command,async(_row,retained,recovery)=>{
  assert.equal(recovery,true);assert.deepEqual(retained,command(row));return 'verified';
 });
 pending.resolve('unknown');
 await assert.rejects(oldRun,/批次已变化/);
 assert.equal(state.open().rows[0].state,'verified');
});
