import ts from 'typescript';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {getRecordableRecipe,listRecipes} from '../src/cooking/catalog.ts';
import {cookingPlansPath} from '../src/cooking/plan-config.ts';
import {createCookingPlanHandler} from '../src/cooking/plan-http.ts';
import type {Transaction} from '../src/platform/contracts.ts';
import test from'node:test';import assert from'node:assert/strict';import{execFileSync}from'node:child_process';import{readFileSync}from'node:fs';
test('default-disabled real runtime returns503 without falling back to fixture or a production URL',()=>{
 const script=`const m=await import('./src/platform/runtime.ts');const r=await m.handlePlatformRequest(new Request('http://127.0.0.1:3190/api/platform/todos'));console.log(JSON.stringify({status:r.status,body:await r.json()}));`;
 for(const activation of ['0','1']){const output=execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_ENV:'test',LIFEOS_PLATFORM_CANDIDATE:activation,DATABASE_URL:'postgres://fixture.invalid/not-allowed'},encoding:'utf8'});const r=JSON.parse(output);assert.equal(r.status,503);assert.equal(r.body.error.code,'PLATFORM_UNAVAILABLE');assert.doesNotMatch(output,/fixture\.invalid|password|secret/i);}
});
test('proposed migration is isolated, owner-scoped and unapplied; has no account or role bootstrap',()=>{
 const sql=readFileSync(new URL('../db/0001_platform_candidate.sql',import.meta.url),'utf8');assert.match(sql,/current_database\(\).*lifeos_platform_test_/);assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g)??[]).length,4);assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g)??[]).length,4);assert.equal((sql.match(/WITH CHECK\(owner_id=current_setting/g)??[]).length,4);assert.doesNotMatch(sql,/CREATE\s+(ROLE|USER)|DROP\s|TRUNCATE\s|INSERT INTO lifeos_platform\.platform_user/i);assert.match(sql,/FOREIGN KEY\(owner_id,original_entry_id\)/);assert.match(sql,/GRANT UPDATE\(draft,revision,updated_at,original_entry_id\)/);
});


test('the public platform route presents its unavailable code without isolation diagnostics',async()=>{
 const module={exports:{} as Record<string,(request:Request)=>Promise<Response>>};
 const source=readFileSync(new URL('../app/api/platform/[[...resource]]/route.ts',import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
 const headers={'cache-control':'private, no-store',vary:'Cookie'};
 let response=Response.json({error:{code:'PLATFORM_UNAVAILABLE',message:'Synthetic runtime configuration diagnostic'}},{status:503,headers});
 new Function('require','module','exports',code)((path:string)=>{
  assert.ok(path.endsWith('/platform/runtime'));
  return {handlePlatformRequest:async()=>response};
 },module,module.exports);
 const request=new Request('https://fixture.invalid/api/platform/personal/status');
 const unavailable=await module.exports.GET(request);
 assert.equal(unavailable.status,503);
 assert.equal(unavailable.headers.get('cache-control'),'private, no-store');
 assert.equal(unavailable.headers.get('vary'),'Cookie');
 assert.deepEqual(await unavailable.json(),{error:{code:'PLATFORM_UNAVAILABLE',message:'服务暂不可用，请稍后重试。'}});
 response=Response.json({error:{code:'PERSONAL_SNAPSHOT_UNAVAILABLE',message:'原有错误'}},{status:503,headers});
 assert.equal(await module.exports.GET(request),response);
 response=new Response('upstream temporarily unavailable',{status:503,headers:{'content-type':'application/json'}});
 assert.equal(await module.exports.GET(request),response);
 response=Response.json({error:{code:'OWNER_ONLY'}},{status:403,headers});
 assert.equal(await module.exports.GET(request),response);
});

test('three concurrent owner recipe writes retain identity checks outside the held writer pool',async()=>{
 const ownerId='synthetic-recipe-owner',spaceId='synthetic-recipe-space',ownerEmail='recipe@example.invalid';
 const origin='https://recipe.example.invalid',target={ownerId,ownerEmail,baseURL:origin,databaseURL:'postgres://synthetic.invalid/lifeos'};
 const personal={...target,spaceId,databaseName:'synthetic',approval:'personal-manual-v1',allowedTypes:['todo','journal'],
  cookingEnabled:true,recipeSelectionEnabled:true} as const;
 const allHeld=Promise.withResolvers<void>();
 const pools: SyntheticPool[]=[];
 let writerHolders=0,saturatedReaderChecks=0,guardRechecks=0,commandsWritten=0;
 class SyntheticPool{
  readonly max:number;
  restricted=false;
  ownerMfa=false;
  constructor(options:{max:number}){this.max=options.max;pools.push(this);}
  readOwner(){
   if(writerHolders===3){
    if(this===pools[0]){saturatedReaderChecks++;throw Error('Writer pool has no available owner-read connection');}
    guardRechecks++;
   }
   return {userId:ownerId,email:ownerEmail};
  }
  async end(){}
 }
 class SyntheticRepository{
  private readonly writer:SyntheticPool;
  constructor(writer:SyntheticPool){this.writer=writer;}
  async transaction<T>(_owner:string,_key:string,apply:(tx:Transaction)=>Promise<T>){
   assert.equal(this.writer,pools[0]);
   assert.equal(this.writer.max,3);
   if(++writerHolders===this.writer.max)allHeld.resolve();
   await allHeld.promise;
   try{return await apply({
    lockRecordIdentity:async()=>{},receipt:async()=>null,get:async()=>null,
    write:async()=>{commandsWritten++;},saveReceipt:async()=>{},
   } as unknown as Transaction);}
   finally{writerHolders--;}
  }
 }
 const mocks:Record<string,object>={
  pg:{Pool:SyntheticPool},
  './config.ts':{readPlatformConfig:()=>target},
  '../personal-candidate/config.ts':{readPersonalConfig:()=>personal},
  './postgres.ts':{PostgresPlatformRepository:SyntheticRepository,verifyRestrictedPool:async(pool:SyntheticPool)=>{pool.restricted=true;}},
  '../personal-candidate/owner-mfa.ts':{verifyOwnerMfaPool:async(pool:SyntheticPool)=>{assert.equal(pool.restricted,true);pool.ownerMfa=true;}},
  '../agent-api/config.ts':{readAgentBusinessModules:()=>({classification:false})},
  '../business-mcp-oauth/boundary.ts':{readBusinessOAuthConfig:()=>null},
  '../personal-candidate/auth-policy.ts':{personalAuthPolicy:()=>({assertSessionWrite:async()=>{}})},
  '../personal-candidate/account-access.ts':{readOwnerAccountAccess:()=>false,ownerAccountAccess:()=>null},
  '../personal-candidate/owner-recovery-lock.ts':{ownerRecoveryLock:()=>null,ownerRecoveryRateLimit:()=>null},
  '../personal-candidate/owner-recovery-access.ts':{ownerRecoveryAccess:()=>null},
  '../agent-authority/owner-adapter.ts':{createOwnerAuthority:()=>null},
  '../personal-candidate/runtime-http.ts':{createPersonalPlatformHandler,requirePersonalBusinessWrite:()=>{}},
  '../cooking/plan-http.ts':{createCookingPlanHandler},
  './auth.ts':{
   createPlatformAuth:(_config:unknown,pool:SyntheticPool,options:{readOnlySessions?:boolean})=>{
    if(options.readOnlySessions){assert.equal(pool.restricted,true);assert.equal(pool.ownerMfa,true);}
    return pool;
   },
   readOwnerPrincipal:async(pool:SyntheticPool)=>pool.readOwner(),
   readOwnerMfaState:async(pool:SyntheticPool)=>({kind:'ready',principal:pool.readOwner()}),
  },
 };
 const source=readFileSync(new URL('../src/platform/runtime.ts',import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
 const runtime={exports:{} as {handlePlatformRequest:(request:Request)=>Promise<Response>}};
 new Function('require','module','exports',code)((path:string)=>mocks[path]??{},runtime,runtime.exports);
 const closed=await runtime.exports.handlePlatformRequest(new Request(origin+cookingPlansPath,{method:'POST',headers:{host:new URL(origin).host,origin}}));
 assert.equal(closed.status,404);
 assert.equal(commandsWritten,0);
 const recipes=listRecipes().filter(recipe=>!!getRecordableRecipe(recipe.id)).slice(0,3);
 assert.equal(recipes.length,3);
 const statuses=await Promise.all(recipes.map(async({id},index)=>{
  const response=await runtime.exports.handlePlatformRequest(new Request(origin+'/api/platform/personal/cooking/recipes/'+id,{
   method:'PUT',headers:{host:new URL(origin).host,origin,'content-type':'application/json','idempotency-key':'synthetic-concurrent-recipe-'+index},
   body:JSON.stringify({selected:true,expectedRevision:null,expectedOwnerId:ownerId,expectedSpaceId:spaceId}),
  }));
  return response.status;
 }));
 assert.deepEqual(statuses,[201,201,201]);
 assert.equal(pools.length,2);
 assert.deepEqual(pools.map(pool=>[pool.max,pool.restricted,pool.ownerMfa]),[[3,true,true],[2,true,true]]);
 assert.equal(saturatedReaderChecks,0);
 assert.ok(guardRechecks>=3,'the requests must revalidate while every writer is held');
 assert.equal(commandsWritten,3);
});
