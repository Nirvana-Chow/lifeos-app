import assert from 'node:assert/strict';
import test from 'node:test';
import {makePersonalCommand, type PersonalCommand} from '../src/personal-candidate/client.ts';
import {TaskStatusBatch,type BatchStatusTarget} from '../src/personal-candidate/task-status-batch.ts';

const scope={ownerId:'synthetic-owner',spaceId:'synthetic-space'};
const target=(index:number):BatchStatusTarget=>({id:`10000000-0000-4000-8000-00000000000${index}`,
 sourceId:`20000000-0000-4000-8000-00000000000${index}`,revision:4,title:`Synthetic ${index}`});
const command=(row:BatchStatusTarget)=>makePersonalCommand(scope,'todo',row.id,
 {title:row.title,notes:'original notes',dueOn:null,status:'in_progress'},'todo-status-batch-'+row.id,true,row.revision);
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
 await resumed.run(command,async(_row,request,recovery)=>{
  sent.push({command:request,recovery});return 'verified';
 });
 assert.deepEqual(sent,[{command:command(rows[0]),recovery:false},{command:command(rows[1]),recovery:false},
  {command:command(rows[1]),recovery:true},{command:command(rows[2]),recovery:false}]);
 assert.deepEqual(resumed.rows.map(row=>row.state),['verified','verified','verified']);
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
