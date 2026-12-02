import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createNamedTodoTopicApprovalReader} from '../src/agent-api/named-todo-topics-postgres.ts';
import {namedTodoTopicDependencies,namedTodoTopicScopes,type NamedTodoTopicApproval} from '../src/agent-api/named-todo-topics.ts';
import {PostgresPlatformRepository,type SqlPool} from '../src/platform/postgres.ts';

const operationId='createTodoWithTopicNames';
const approval:NamedTodoTopicApproval={grantId:'synthetic-pg-key',ownerId:'synthetic-pg-owner',spaceId:'synthetic-pg-space',operationId,
 revision:7,requiredScopes:namedTodoTopicScopes,requiredOperations:namedTodoTopicDependencies[operationId]};
const modules={organization:true,classification:false,businessDataPolicy:true};

function pool(respond:(sql:string)=>Record<string,unknown>[]){
 const calls:{sql:string;args?:unknown[];connection:number}[]=[];
 let connections=0,released=0;
 const port:SqlPool={connect:async()=>{
  const connection=++connections;
  return {query:async(sql,args)=>{
   calls.push({sql,args,connection});
   const rows=respond(sql);
   return {rows,rowCount:rows.length};
  },release:()=>{released++;}};
 }};
 return {port,calls,released:()=>released};
}

test('the named proof reader qualifies separate roles and pins both SQL bodies, with no business mutation',async()=>{
 let ready=true;
 const verifier=pool(sql=>sql.startsWith('WITH expected')?[{qualified:ready}]:[{revision:7}]);
 const runtime=pool(()=>[{qualified:true}]);
 const reader=createNamedTodoTopicApprovalReader(verifier.port,runtime.port,'synthetic-approval-db');
 assert.equal(await reader.ready(),true);
 assert.deepEqual(await reader.readApproval(approval),approval);
 const query=verifier.calls.at(-1)!;
 assert.match(query.sql,/SELECT lifeos_agent\.read_named_todo_topic_approval\(/);
 assert.deepEqual(query.args,[approval.grantId,approval.ownerId,approval.spaceId,operationId]);
 assert.equal(verifier.calls.at(-2)?.connection,query.connection);
 assert.equal(verifier.calls[0]?.args?.[0],'lifeos_agent_verifier');
 assert.equal(runtime.calls[0]?.args?.[0],'lifeos_platform_candidate_runtime');
 assert.equal(verifier.calls[0]?.args?.[2],'synthetic-approval-db');
 assert.equal(runtime.calls[0]?.args?.[2],'synthetic-approval-db');
 assert.equal(runtime.calls.length,1);
 const migration=readFileSync(new URL('../db/0030_named_todo_topic_approval.proposed.sql',import.meta.url),'utf8');
 const pins=JSON.parse(String(verifier.calls[0]?.args?.[1])) as string[][];
 assert.deepEqual(pins.map(pin=>pin[3]),['approval_read','approval_lock'].map(tag=>{
  const body=migration.split('$'+tag+'$')[1];
  assert.ok(body);
  return createHash('sha256').update(body).digest('hex');
 }));
 ready=false;
 assert.equal(await reader.ready(),false);
 assert.equal(await reader.readApproval(approval),null);
 assert.equal(verifier.calls.filter(call=>call.sql.startsWith('SELECT lifeos_agent.read_named_todo_topic_approval')).length,1);
 assert.equal(verifier.released(),4);
 assert.equal(runtime.released(),2);
});

test('the named repository opt-in issues the exact policy and approval claim only on the original transaction',async()=>{
 const storage=pool(sql=>sql.includes('assert_named_todo_topic_approval')?[{allowed:true}]:[]);
 const legacy=new PostgresPlatformRepository(storage.port,true,true,modules);
 await legacy.transaction(approval.ownerId,'synthetic-legacy-named',async tx=>assert.equal(tx.lockNamedTodoTopicApproval,undefined));
 assert.equal(storage.calls.some(call=>call.sql.includes('assert_named_todo_topic_approval')),false);
 const candidate=new PostgresPlatformRepository(storage.port,true,true,modules,false,false,true);
 await candidate.transaction(approval.ownerId,'synthetic-current-named',async tx=>{
  assert.ok(tx.lockNamedTodoTopicApproval);
  assert.equal(await tx.lockNamedTodoTopicApproval({...approval,ownerId:'other-owner'}),false);
  assert.equal(await tx.lockNamedTodoTopicApproval(approval),true);
 });
 const second=storage.calls.filter(call=>call.connection===2);
 assert.equal(second[0]?.sql,'BEGIN ISOLATION LEVEL READ COMMITTED');
 assert.deepEqual(second.find(call=>call.sql.includes('set_config'))?.args,[approval.ownerId]);
 const gates=second.filter(call=>call.sql.includes('assert_named_todo_topic_approval'));
 assert.equal(gates.length,1);
 assert.deepEqual(gates[0]!.args,[approval.grantId,approval.ownerId,approval.spaceId,operationId,approval.revision,
  approval.requiredScopes,approval.requiredOperations]);
 assert.equal(second.at(-1)?.sql,'COMMIT');
 assert.equal(storage.released(),2);
});
