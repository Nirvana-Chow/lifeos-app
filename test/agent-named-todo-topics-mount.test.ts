import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {agentRuntimeKeys} from '../src/agent-api/config.ts';
import {personalConfigKeys} from '../src/personal-candidate/config.ts';

const flag='LIFEOS_AGENT_NAMED_TODO_TOPICS';
const origin='https://named-mount.example.invalid',owner='synthetic-mount-owner',space='synthetic-mount-space';
const database='lifeos_platform_test_local',grant='synthetic-current-grant',token='synthetic-mount-native-key';
const verifier='lifeos_agent_verifier',writer='lifeos_platform_candidate_runtime';
const operation='createTodoWithTopicNames',scope=['todo:read','todo:write','organization:read','organization:write'];
const runtime=new URL('../src/agent-api/runtime.ts',import.meta.url);
const registerHooks=(nodeModule as typeof nodeModule & {
 registerHooks:(hooks:{resolve:nodeModule.ResolveHook})=>{deregister:()=>void};
}).registerHooks;
const baseline={
 LIFEOS_PLATFORM_CANDIDATE:'1',LIFEOS_PLATFORM_TARGET:'isolated-test',LIFEOS_PLATFORM_BASE_URL:origin,
 LIFEOS_PLATFORM_TRANSPORT:'https-origin',LIFEOS_PLATFORM_HTTPS_HOST:new URL(origin).host,
 LIFEOS_PLATFORM_OWNER_ID:owner,LIFEOS_PLATFORM_OWNER_EMAIL:'owner@example.invalid',
 LIFEOS_PLATFORM_SECRET:'synthetic-mount-platform-secret-0000000000',
 LIFEOS_PLATFORM_TEST_DATABASE_URL:`postgresql://${writer}:fixture-only@127.0.0.1:55432/${database}`,
 LIFEOS_PERSONAL_ENABLED:'1',LIFEOS_PERSONAL_APPROVED:'personal-manual-v1',LIFEOS_PERSONAL_OWNER_ID:owner,
 LIFEOS_PERSONAL_OWNER_EMAIL:'owner@example.invalid',LIFEOS_PERSONAL_SPACE_ID:space,LIFEOS_PERSONAL_DATABASE_NAME:database,
 LIFEOS_PERSONAL_B_CANDIDATE:'project-domain-v1',LIFEOS_PERSONAL_ALLOWED_TYPES:'todo,journal,project,domain,topic',
 LIFEOS_PERSONAL_READONLY_LOGIN:'owner-session-v1',LIFEOS_PERSONAL_BUSINESS_WRITES:'owner-managed-v1',
 LIFEOS_AGENT_API_ENABLED:'1',LIFEOS_AGENT_ORGANIZATION:'organization-v1',LIFEOS_AGENT_ALL_BUSINESS_DATA:'all-personal-business-v1',
 LIFEOS_AGENT_API_DATABASE_URL:`postgresql://${verifier}:fixture-only@127.0.0.1:55432/${database}`,
 LIFEOS_AGENT_API_SECRET:'synthetic-mount-agent-secret-000000000000',
};
const catalog={version:'all-personal-business-v1',enabled:true,operations:[
 {id:'getTodo',requiredScopes:['todo:read'],enabled:true},
 ...['createTodo','updateTodo'].map(id=>({id,requiredScopes:['todo:write'],enabled:true})),
 {id:'createOrganization',requiredScopes:['organization:read','organization:write'],enabled:true},
]};
const input={confirmed:true,fields:{title:'Synthetic mounted task',notes:'',dueOn:null,status:'open',
 personal:{project:null,domain:null,topics:[]}},topicNames:['Synthetic mounted label']};

type Fixture={enabled?:boolean;unqualified?:string;wrongDatabase?:boolean;missingOriginalFence?:boolean;noApproval?:boolean;revoked?:boolean};
async function withMount(options:Fixture,run:(handler:typeof import('../src/agent-api/runtime.ts')['handleAgentRequest'],
 calls:{sql:string;args:unknown[];role:string;connection:number}[])=>Promise<void>){
 const name='__lifeos_named_topic_mount_'+randomUUID();
 const globals=globalThis as Record<string,unknown>;
 const calls:{sql:string;args:unknown[];role:string;connection:number}[]=[];
 let connections=0;
 class Pool {
  readonly role:string;
  constructor({connectionString}:{connectionString:string}){
   const target=new URL(connectionString);
   assert.equal(target.pathname,'/'+database);assert.equal(target.host,'127.0.0.1:55432');
   this.role=target.username;
   assert.ok([verifier,writer].includes(this.role));
  }
  query=async(sql:string,args:unknown[]=[],connection=0)=>{
   calls.push({sql,args,role:this.role,connection});
   let rows:object[]=[];
   if(sql.includes(' AS rls_tables,')){
    rows=[{role:this.role,superuser:false,create_db:false,create_role:false,bypass_rls:false,memberships:0,
     owns_objects:0,can_create_schema:false,can_create_database:false,rls_tables:4,forced_tables:4,version:2}];
   }else if(sql.includes(' AS can_verify,'))rows=[{role:this.role,database:options.wrongDatabase?'wrong-db':database,restricted:true}];
   else if(sql.includes(' AS can_fence,'))rows=[{can_fence:true,no_key_access:true,no_key_column_access:true}];
   else if(sql.includes(' AS registry_safe'))rows=[{functions_safe:true,registry_safe:true}];
   else if(sql.includes(' AS functions_safe,'))rows=[{functions_safe:true}];
   else if(sql.includes(' AS fence_source,'))rows=[{version:true,language_source:true,fence_source:!options.missingOriginalFence,can_validate:false,marker_safe:true}];
   else if(sql.includes('business_policy_catalog() AS catalog'))rows=[{catalog}];
   else if(sql.includes('SELECT id, "referenceId", metadata, permissions'))rows=[{id:grant,referenceId:owner,
    metadata:{spaceId:space,businessDataPolicy:'all-personal-business-v1'},permissions:{todo:['read','write'],organization:['read','write']},
    enabled:true,expiresAt:new Date('2099-01-01T00:00:00Z')}];
   else if(sql.includes(' AS qualified'))rows=[{qualified:args[0]===this.role&&args[2]===database&&this.role!==options.unqualified}];
   else if(sql.startsWith('SELECT lifeos_agent.read_named_todo_topic_approval'))rows=[{revision:options.noApproval?null:5}];
   else if(sql.startsWith('SELECT lifeos_agent.assert_named_todo_topic_approval'))rows=[{allowed:!options.revoked}];
   return {rows,rowCount:rows.length};
  };
  async connect(){const id=++connections;return {query:(sql:string,args?:unknown[])=>this.query(sql,args,id),release(){}};}
  async end(){}
 }
 globals[name]={Pool,betterAuth:()=>({$context:Promise.resolve(),api:{verifyApiKey:async({body}:{body:{key:string}})=>
  ({valid:body.key===token,key:{id:grant,metadata:{spaceId:space}}})}}),apiKey:()=>({})};
 const modules:Record<string,string>={'pg':'Pool','better-auth':'betterAuth','@better-auth/api-key':'apiKey'};
 const hook=registerHooks({resolve(specifier,context,next){
  const member=modules[specifier];
  if(!member||context.parentURL?.split('?')[0]!==runtime.href)return next(specifier,context);
  const source=`export const ${member}=globalThis[${JSON.stringify(name)}].${member};`;
  return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
 }});
 const scoped=new Set([...Object.keys(baseline),...agentRuntimeKeys,...personalConfigKeys,'LIFEOS_PERSONAL_SESSION_DURATION',flag]);
 const saved=Object.fromEntries([...scoped].map(key=>[key,process.env[key]]));
 for(const key of scoped)delete process.env[key];
 Object.assign(process.env,baseline,options.enabled?{[flag]:'named-todo-topic-approval-v1'}:{});
 try{
  const {handleAgentRequest}=await import(runtime.href+'?case='+name) as typeof import('../src/agent-api/runtime.ts');
  await run(handleAgentRequest,calls);
 }finally{
  hook.deregister();delete globals[name];
  for(const key of scoped)delete process.env[key];
  for(const [key,value]of Object.entries(saved))if(value!==undefined)process.env[key]=value;
 }
}

function request(path:string,body?:unknown){
 return new Request(origin+'/api/platform/agent'+path,{method:body?'POST':'GET',headers:{
  host:new URL(origin).host,authorization:'Bearer '+token,...(body?{'content-type':'application/json','idempotency-key':'synthetic-mounted-command'}:{})},
  ...(body?{body:JSON.stringify(body)}:{})});
}

test('the actual Agent dispatcher mounts named topics only with the explicit binding and both qualified database roles',async()=>{
 for(const options of [{},{enabled:true,unqualified:verifier},{enabled:true,unqualified:writer},
  {enabled:true,wrongDatabase:true},{enabled:true,missingOriginalFence:true},{enabled:true,noApproval:true}] satisfies Fixture[]){
  await withMount(options,async(handler,calls)=>{
   const discover=await handler(request('/v2/capabilities'));
   if('wrongDatabase'in options)assert.equal(discover.status,503);
   else{
    assert.equal(discover.status,200);
    const ids=(await discover.json()).operations.map((entry:{id:string})=>entry.id);
    assert.ok(ids.includes('createTodo'));
    assert.ok(!ids.includes(operation));
   }
   const post=await handler(request('/v1/todos/named-topics',input));
   assert.equal(post.status,'noApproval'in options?403:'enabled'in options?503:404);
   assert.equal(calls.some(call=>call.sql.startsWith('SELECT lifeos_agent.assert_named_todo_topic_approval')),false);
   assert.equal(calls.some(call=>call.sql.startsWith('INSERT INTO lifeos_platform.platform_record')),false);
  });
 }
 await withMount({enabled:true},async(handler,calls)=>{
  const discover=await handler(request('/v2/capabilities'));
  assert.equal(discover.status,200);
  assert.ok((await discover.json()).operations.some((entry:{id:string})=>entry.id===operation));
  const saved=await handler(request('/v1/todos/named-topics',input));
  assert.equal(saved.status,201);assert.equal((await saved.json()).topicNamesReceipt.labels[0].name,'Synthetic mounted label');
  const check=calls.find(call=>call.sql.startsWith('SELECT lifeos_agent.assert_named_todo_topic_approval'))!;
  assert.equal(check.role,writer);
  assert.deepEqual(check.args,[grant,owner,space,operation,5,scope,['createOrganization','createTodo']]);
  const tx=calls.filter(call=>call.connection===check.connection);
  assert.match(tx[0]!.sql,/^BEGIN /);
  assert.ok(tx.findIndex(call=>call===check)<tx.findIndex(call=>call.sql.startsWith('SELECT digest,response')));
  assert.equal(tx.filter(call=>call.sql.startsWith('INSERT INTO lifeos_platform.platform_record')).length,2);
  assert.equal(tx.at(-1)?.sql,'COMMIT');
  assert.ok(calls.some(call=>call.role===verifier&&call.sql.startsWith('SELECT lifeos_agent.read_named_todo_topic_approval')));
  delete process.env[flag];
  const disabled=await handler(request('/v2/capabilities'));
  assert.equal(disabled.status,200);
  assert.ok(!(await disabled.json()).operations.some((entry:{id:string})=>entry.id===operation));
  assert.equal((await handler(request('/v1/todos/named-topics',input))).status,503);
  assert.equal(calls.filter(call=>call.sql.startsWith('SELECT lifeos_agent.assert_named_todo_topic_approval')).length,1);
 });
 await withMount({enabled:true,revoked:true},async(handler,calls)=>{
  const denied=await handler(request('/v1/todos/named-topics',input));
  assert.equal(denied.status,403);assert.deepEqual(await denied.json(),{error:'WRITE_GRANT_REVOKED'});
  assert.equal(calls.some(call=>call.sql.startsWith('SELECT digest,response')),false);
  assert.equal(calls.some(call=>call.sql.startsWith('INSERT INTO lifeos_platform.platform_record')),false);
 });
});
